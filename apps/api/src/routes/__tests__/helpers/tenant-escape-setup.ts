/**
 * Real-database setup for the cross-tenant escape suite (tenancy.md §7).
 *
 * This is the ONLY api test that hits the live Supabase instance (the dedicated TEST project:
 * see ./live-test-env.ts and docs/test-database.md). It uses two
 * connections:
 *   - appClient  : connects as `campass_app` (NOSUPERUSER NOBYPASSRLS) via the
 *                  transaction pooler (apps/api/.env DATABASE_URL). RLS enforces
 *                  for this role, so the escape tests exercise it through
 *                  `withTenant`.
 *   - adminClient: connects as `postgres` (bypasses RLS) via the session pooler
 *                  (packages/db/.env.test DIRECT_URL). Used ONLY in setup/teardown to
 *                  seed and delete the two test institutions and to inspect
 *                  pg_catalog in the meta-test.
 *
 * It seeds two institutions (A and B) with overlapping-shaped data so cross-tenant
 * IDs are plausible, and tears that data down afterwards (scoped by captured IDs /
 * the ESCAPE_TEST_ prefix — never a blanket delete).
 *
 * Secret values are read from the .env.test files into env vars and never printed.
 */
import { PrismaClient } from "@prisma/client";
import { appDatabaseUrl, adminDatabaseUrl, pinLiveTestEnv } from "./live-test-env.js";


// Pin the shared @campusgate/db singleton to the campass_app connection BEFORE it
// is imported, so `withTenant` runs through the RLS-subject role.
pinLiveTestEnv("app-only");

/** campass_app connection — the RLS-subject client the escape tests exercise. */
export const appClient = new PrismaClient({
  datasources: { db: { url: appDatabaseUrl } },
  log: ["error"],
});

/** postgres connection — bypasses RLS; setup/teardown + pg_catalog inspection only. */
export const adminClient = new PrismaClient({
  datasources: { db: { url: adminDatabaseUrl } },
  log: ["error"],
});

/** Unique marker so teardown deletes exactly what setup created. */
export const PREFIX = "ESCAPE_TEST_";

export interface SeededTenant {
  institutionId: string;
  departmentId: string;
  userId: string;
  studentProfileId: string;
  reasonId: string;
  gateId: string;
  gatePassId: string;
  membershipId: string;
  membershipRoleId: string;
  institutionModuleId: string;
  // FEAT-003 academics tables (design §10.1). The append-only revision table is
  // NOT seeded here (the trigger blocks even adminClient — audit_events precedent).
  academicSessionId: string;
  academicTermId: string;
  programId: string;
  calendarDayId: string;
  // FEAT-003 SIS tables (design §9.3). student_documents is seeded (standard
  // pair, child of the seeded studentProfile); student_profile_history is NOT
  // seeded — its BEFORE UPDATE OR DELETE trigger blocks even adminClient in the
  // shared teardown (the audit_events / academic_calendar_day_revisions
  // precedent). Its append-only behaviour is proven by the self-contained case
  // in the escape suite + the SIS regression suite.
  studentDocumentId: string;
  // FEAT-004 Phase-3 classes tables (design §6). The eight mutable tables are
  // seeded here (standard RLS pair) so the read/spoofed-write/foreign-parent
  // escape tests can prove campass_app cannot see or forge the other tenant's
  // rows. The ninth table, schedule_revisions, is append-only (its trigger
  // blocks UPDATE/DELETE even for adminClient), so it is EXCLUDED from this
  // generic seed/cleanup loop and proven by the self-contained case in the
  // escape suite — the audit_events / student_profile_history precedent.
  courseId: string;
  subjectId: string;
  classSectionId: string;
  classEnrollmentId: string;
  facultyUserId: string;
  facultyProfileId: string;
  facultyAssignmentId: string;
  timetableId: string;
  scheduledClassId: string;
  // Phase-4 attendance MUTABLE tables (design §9). The three mutable tables are
  // seeded here (standard RLS pair). attendance_record_history is append-only
  // (its trigger blocks UPDATE/DELETE even for adminClient), so it is EXCLUDED
  // from this generic seed/cleanup loop and proven by the self-contained case —
  // the schedule_revisions / student_profile_history precedent.
  attendanceSessionId: string;
  attendanceRecordId: string;
  attendanceCorrectionId: string;
  // Phase-5 library tables (design §3). The five tables all use the standard RLS
  // pair (no append-only table this phase), so they are seeded here in child-safe
  // order (title -> copy -> loan/reservation/fine) and torn down child-first. The
  // seeded loan flips its copy to ISSUED; a second copy stays AVAILABLE for the
  // reservation. No history/append-only library table exists, so there is no
  // trigger-disable teardown dance for this phase.
  bookTitleId: string;
  bookCopyId: string;
  bookCopyReservedId: string;
  libraryLoanId: string;
  bookReservationId: string;
  libraryFineId: string;
  // Phase-6 admissions tables (design §5). The FIVE standard-pair tables
  // (admission_campaigns, admission_campaign_programs, applications,
  // application_documents, admission_offers, enrollments) are seeded here so the
  // read/spoofed-write/foreign-parent escape tests can prove campass_app cannot
  // see or forge the other tenant's rows. application_reviews is APPEND-ONLY (its
  // BEFORE UPDATE OR DELETE trigger blocks even adminClient in the shared
  // teardown), so it is EXCLUDED from this generic seed/cleanup loop and proven
  // by the self-contained case — the schedule_revisions / audit_events precedent.
  admissionCampaignId: string;
  admissionCampaignProgramId: string;
  applicationId: string;
  applicationDocumentId: string;
  admissionOfferId: string;
  enrollmentId: string;
  // FEAT-004 (Phase-7 fees slice 1) tables (design §D.2/§D.3/§D.4). The four
  // mutable/guarded tables are seeded here: a FeeStructure + FeeComponent, a
  // StudentCharge on the ALREADY-seeded studentProfile, and a
  // payment_transactions CREATED row with a targetChargeIds array. The three
  // fully-append-only tables (payment_allocations, receipts,
  // processed_webhook_events) are DELIBERATELY NOT seeded here — their BEFORE
  // UPDATE OR DELETE trigger blocks even adminClient in the shared teardown (the
  // application_reviews / student_profile_history precedent); their append-only
  // behaviour is proven by the self-contained cases in the escape suite + the
  // fees-behavioral suite. The payment_transactions + student_charges
  // column-guard triggers forbid DELETE unconditionally, so those two are
  // deleted in teardown within a scoped trigger-disable (the audit_events dance).
  feeStructureId: string;
  feeComponentId: string;
  studentChargeId: string;
  paymentTransactionId: string;
  // Phase-7 fees slice 7.1 (design §E.1/§E.2). The two mutable/guarded tables are
  // seeded: a ConcessionDefinition (standard pair) and a Refund (REQUESTED,
  // razorpayRefundId NULL, unique idempotencyKey per tenant; the refunds_guard
  // forbids DELETE, so teardown disables it within a scoped trigger-disable). The
  // four INSERT-only tables (student_concessions, concession_credits,
  // refund_reversals, adjustments) are DELIBERATELY NOT seeded here — their BEFORE
  // UPDATE OR DELETE trigger blocks even adminClient in the shared teardown; their
  // append-only behaviour is proven by the self-contained cases.
  concessionDefinitionId: string;
  refundId: string;
  // Phase-8 exams tables (design §7). The SIX mutable/column-guard tables are
  // seeded here (examinations + marks_records carry column-guard triggers; the
  // other four are standard-pair). Seed order respects the RESTRICT composite
  // FKs: examination -> grading_scheme -> grade_band -> exam_schedule ->
  // assessment -> candidate -> marks_record. The THREE INSERT-only tables
  // (marks_record_history, result_publications, result_snapshots) are
  // DELIBERATELY NOT seeded here — their BEFORE UPDATE OR DELETE trigger blocks
  // even adminClient in the shared teardown (the payment_allocations / receipts /
  // application_reviews precedent); their append-only behaviour is proven by the
  // self-contained case in the escape suite + the exams-behavioral suite. The
  // examinations + marks_records column-guard triggers forbid DELETE
  // unconditionally, so teardown deletes those two within a scoped
  // trigger-disable (the audit_events dance).
  examinationId: string;
  gradingSchemeId: string;
  gradeBandId: string;
  examScheduleId: string;
  assessmentId: string;
  candidateId: string;
  marksRecordId: string;
  // Phase-8 slice 8.2 (design §7/§17). reeval_requests is a column-guard-class
  // table (forward-only status + frozen identity), seeded here with its parent
  // result_publications row (result_publications is INSERT-only in 8.1 but in 8.2
  // carries a column guard that permits PUBLISHED->SUPERSEDED; it is seeded via
  // adminClient either way). The reeval row's teardown uses a scoped
  // DISABLE TRIGGER "reeval_requests_guard" dance (the examinations/marks_records
  // precedent). result_publications is also deleted in teardown within a scoped
  // trigger-disable because its column guard forbids DELETE unconditionally.
  resultPublicationId: string;
  reevalRequestId: string;
  // Phase-9.1 Faculty Management (design §B.2). The THREE mutable tables
  // (faculty_qualifications, faculty_workload_policies, faculty_workloads) are
  // seeded here (standard RLS pair), children of the ALREADY-seeded
  // facultyProfile + academicTerm. faculty_teaching_history is STRICTLY
  // append-only (its BEFORE UPDATE OR DELETE trigger blocks even adminClient in
  // the shared teardown), so it is EXCLUDED from this generic seed/cleanup loop
  // and proven by the self-contained append-only case — the marks_record_history
  // / schedule_revisions precedent.
  facultyQualificationId: string;
  facultyWorkloadPolicyId: string;
  facultyWorkloadId: string;
  // Phase-9.2 HR Management (design §10). The SIX mutable/guarded tables
  // (hr_employees, hr_contracts, hr_leave_policies, hr_leave_applications,
  // hr_shifts, hr_employee_attendance) are seeded here (standard RLS pair;
  // hr_contracts + hr_leave_applications additionally carry column-guard
  // triggers), via a NEW dedicated HR User per tenant (NOT the student/faculty
  // user — hr_employees(institutionId,userId) is unique). The seventh table,
  // hr_employee_attendance_history, is STRICTLY append-only (its BEFORE UPDATE OR
  // DELETE trigger blocks even adminClient in the shared teardown), so it is
  // EXCLUDED from this generic seed/cleanup loop and proven by the self-contained
  // append-only case — the faculty_teaching_history / marks_record_history
  // precedent.
  hrUserId: string;
  hrEmployeeId: string;
  hrContractId: string;
  hrLeavePolicyId: string;
  hrLeaveApplicationId: string;
  hrShiftId: string;
  hrEmployeeAttendanceId: string;
  // Phase-9.3 Hostel Management (design §B.2). The FIVE mutable/guarded tables
  // (hostel_buildings, hostel_rooms, hostel_room_allocations,
  // hostel_leave_applications, hostel_maintenance_requests) are seeded here in
  // child-safe order (building -> room -> ACTIVE allocation on the ALREADY-seeded
  // studentProfile -> leave -> maintenance). hostel_check_events is STRICTLY
  // append-only (its BEFORE UPDATE OR DELETE trigger blocks even adminClient in
  // the shared teardown), so it is EXCLUDED from this generic seed/cleanup loop
  // and proven by the self-contained append-only case — the
  // faculty_teaching_history / marks_record_history precedent. The three
  // column-guard tables (allocations/leave/maintenance) forbid DELETE
  // unconditionally, so teardown deletes them within a scoped trigger-disable
  // (the examinations/marks_records dance).
  hostelBuildingId: string;
  hostelRoomId: string;
  hostelAllocationId: string;
  hostelLeaveId: string;
  hostelMaintenanceId: string;
  // Phase-9.4 Transport Management (design §B.1). All EIGHT tables are mutable
  // (NO append-only transport table this phase), so every one is seeded here (the
  // standard RLS pair) and torn down in the generic child-first loop — none is
  // excluded. Seed order respects the RESTRICT composite FKs: vehicle -> driver
  // -> route -> stop -> ACTIVE assignment (route+vehicle+driver) -> ACTIVE
  // enrollment on the ALREADY-seeded studentProfile (+ the seeded stop) ->
  // maintenance request -> schedule. The three column-guard tables
  // (transport_route_assignments, transport_enrollments,
  // transport_vehicle_maintenance_requests) forbid DELETE unconditionally, so
  // teardown deletes them within a scoped trigger-disable (the
  // examinations/marks_records dance); the five mutable tables are deleted
  // directly.
  transportVehicleId: string;
  transportDriverId: string;
  transportRouteId: string;
  transportStopId: string;
  transportAssignmentId: string;
  transportEnrollmentId: string;
  transportMaintenanceId: string;
  transportScheduleId: string;
  // Phase-9.5 Inventory & Assets Management (design §B.1). The FIVE
  // mutable/guarded tables (inventory_asset_categories, inventory_assets,
  // inventory_stock_items, inventory_maintenance_requests,
  // inventory_audit_sessions) are seeded here (standard RLS pair; assets /
  // maintenance / audit_sessions additionally carry column-guard triggers) in
  // child-safe order (category -> asset -> stock_item -> maintenance (OPEN, moves
  // the asset to IN_MAINTENANCE) -> audit_session). The FOUR append-only tables
  // (inventory_custody_transfers, inventory_stock_movements,
  // inventory_audit_lines, inventory_disposals) ARE seeded here too — their
  // BEFORE UPDATE OR DELETE trigger only blocks UPDATE/DELETE, so adminClient can
  // still INSERT and (with the trigger disabled in teardown) DELETE them. A
  // custody transfer / stock movement / audit line is seeded on the live asset;
  // a disposal is seeded on a SECOND disposable asset so the disposals fixture
  // does not drive the live asset terminal. The three column-guard tables
  // (assets/maintenance/audit_sessions) forbid DELETE unconditionally, and the
  // four append-only tables forbid UPDATE/DELETE, so teardown deletes them all
  // within a scoped trigger-disable (the examinations/marks_records dance).
  inventoryCategoryId: string;
  inventoryAssetId: string;
  inventoryStockItemId: string;
  inventoryMaintenanceId: string;
  inventoryAuditSessionId: string;
  inventoryCustodyTransferId: string;
  inventoryStockMovementId: string;
  inventoryAuditLineId: string;
  inventoryDisposableAssetId: string;
  inventoryDisposalId: string;
  // Phase-9.6 Service Requests Management (5 tables). The three mutable/guarded
  // (types/field_definitions/requests) + the two append-only ledgers
  // (activities/feedback). service_requests forbids DELETE unconditionally and
  // the two ledgers forbid UPDATE/DELETE, so teardown deletes them within a
  // scoped trigger-disable (the inventory dance).
  serviceRequestTypeId: string;
  serviceRequestFieldId: string;
  serviceRequestId: string;
  serviceRequestActivityId: string;
  serviceRequestFeedbackId: string;
  // Phase-9.7 Document Management (6 tables). The three mutable/guarded
  // (document_retention_policies / documents / document_access_grants) + the two
  // append-only ledgers (document_versions / document_access_logs). The document
  // row seeds a version (storageKey is a STRING ONLY — NO blob upload), a
  // user-grant, and an access-log row. documents forbids DELETE unconditionally
  // and the two ledgers forbid UPDATE/DELETE, so teardown deletes them within a
  // scoped trigger-disable (the inventory/service-requests dance).
  documentRetentionPolicyId: string;
  documentId: string;
  documentVersionId: string;
  documentAccessGrantId: string;
  documentAccessLogId: string;
  // Notice board (3 tables). All three guard triggers forbid DELETE, so teardown
  // deletes within a scoped trigger-disable.
  noticeId: string;
  noticeRecipientId: string;
  noticeAttachmentId: string;
  // Guardians (4 tables). links / settings / overdue_alerts carry guard triggers that
  // forbid DELETE, so teardown deletes within a scoped trigger-disable.
  guardianUserId: string;
  guardianProfileId: string;
  guardianLinkId: string;
  guardianSettingsId: string;
  guardianOverdueAlertId: string;
}

export const seeded: { A?: SeededTenant; B?: SeededTenant } = {};

function id(suffix: string): string {
  return `${PREFIX}${suffix}`;
}

/**
 * Retry a DB operation on transient connectivity errors only. The Supabase
 * session pooler (port 5432, used by adminClient) occasionally drops a
 * connection under concurrent load (Prisma P1001); that is a network hiccup, not
 * a logic failure, so setup/teardown retry rather than fail the suite spuriously.
 * This does NOT touch any test assertion.
 */
async function withRetry<T>(fn: () => Promise<T>, attempts = 4): Promise<T> {
  let lastErr: unknown;
  for (let i = 0; i < attempts; i++) {
    try {
      return await fn();
    } catch (err) {
      const msg = String((err as Error)?.message ?? err);
      const transient =
        msg.includes("Can't reach database server") ||
        msg.includes("P1001") ||
        msg.includes("Timed out") ||
        msg.includes("ECONNRESET") ||
        msg.includes("max clients reached") ||
        msg.includes("EMAXCONNSESSION");
      if (!transient || i === attempts - 1) throw err;
      lastErr = err;
      await new Promise((r) => setTimeout(r, 500 * (i + 1)));
    }
  }
  throw lastErr;
}

/**
 * Seed one institution with overlapping-shaped data using deterministic IDs so
 * cleanup is exact. Runs via adminClient (bypasses RLS).
 */
async function seedTenant(key: "A" | "B"): Promise<SeededTenant> {
  const institutionId = id(`inst_${key}`);
  const departmentId = id(`dept_${key}`);
  const userId = id(`user_${key}`);
  const studentProfileId = id(`student_${key}`);
  const reasonId = id(`reason_${key}`);
  const gateId = id(`gate_${key}`);
  const gatePassId = id(`pass_${key}`);
  const membershipId = id(`mbr_${key}`);
  const membershipRoleId = id(`mrl_${key}`);
  const institutionModuleId = id(`imod_${key}`);
  const academicSessionId = id(`asess_${key}`);
  const academicTermId = id(`aterm_${key}`);
  const programId = id(`prog_${key}`);
  const calendarDayId = id(`acd_${key}`);
  const studentDocumentId = id(`sdoc_${key}`);
  // FEAT-004 Phase-3 classes IDs (deterministic so cleanup is exact).
  const courseId = id(`course_${key}`);
  const subjectId = id(`subject_${key}`);
  const classSectionId = id(`section_${key}`);
  const classEnrollmentId = id(`enroll_${key}`);
  const facultyUserId = id(`facuser_${key}`);
  const facultyProfileId = id(`faculty_${key}`);
  const facultyAssignmentId = id(`facassign_${key}`);
  const timetableId = id(`timetable_${key}`);
  const scheduledClassId = id(`sclass_${key}`);
  const attendanceSessionId = id(`asession_${key}`);
  const attendanceRecordId = id(`arecord_${key}`);
  const attendanceCorrectionId = id(`acorr_${key}`);
  // Phase-5 library IDs (deterministic so cleanup is exact).
  const bookTitleId = id(`btitle_${key}`);
  const bookCopyId = id(`bcopy_${key}`);
  const bookCopyReservedId = id(`bcopyr_${key}`);
  const libraryLoanId = id(`lloan_${key}`);
  const bookReservationId = id(`bresv_${key}`);
  const libraryFineId = id(`lfine_${key}`);
  // Phase-6 admissions IDs (deterministic so cleanup is exact). application_reviews
  // is append-only and NOT seeded here.
  const admissionCampaignId = id(`camp_${key}`);
  const admissionCampaignProgramId = id(`campprog_${key}`);
  const applicationId = id(`app_${key}`);
  const applicationDocumentId = id(`appdoc_${key}`);
  const admissionOfferId = id(`offer_${key}`);
  const enrollmentId = id(`enr_${key}`);
  // FEAT-004 fees IDs (deterministic so cleanup is exact).
  const feeStructureId = id(`feestruct_${key}`);
  const feeComponentId = id(`feecomp_${key}`);
  const studentChargeId = id(`charge_${key}`);
  const paymentTransactionId = id(`paytxn_${key}`);
  // Phase-7 fees slice 7.1 IDs (deterministic so cleanup is exact).
  const concessionDefinitionId = id(`concdef_${key}`);
  const refundId = id(`refund_${key}`);
  // Phase-8 exams IDs (deterministic so cleanup is exact).
  const examinationId = id(`exam_${key}`);
  const examGradingSchemeId = id(`gscheme_${key}`);
  const gradeBandId = id(`gband_${key}`);
  const examScheduleId = id(`eschedule_${key}`);
  const assessmentId = id(`assess_${key}`);
  const candidateId = id(`cand_${key}`);
  const marksRecordId = id(`mark_${key}`);
  // Phase-8 slice 8.2 IDs (deterministic so cleanup is exact).
  const resultPublicationId = id(`rpub_${key}`);
  const reevalRequestId = id(`reeval_${key}`);
  // Phase-9.1 faculty-management IDs (deterministic so cleanup is exact). The
  // append-only faculty_teaching_history is NOT seeded here (self-contained case).
  const facultyQualificationId = id(`fqual_${key}`);
  const facultyWorkloadPolicyId = id(`fwpol_${key}`);
  const facultyWorkloadId = id(`fwork_${key}`);
  // Phase-9.2 HR Management IDs (deterministic so cleanup is exact). A dedicated
  // HR user per tenant (the student/faculty users are already consumed by other
  // domains and hr_employees(institutionId,userId) is unique). The append-only
  // hr_employee_attendance_history is NOT seeded here (self-contained case).
  const hrUserId = id(`hruser_${key}`);
  const hrEmployeeId = id(`hremp_${key}`);
  const hrContractId = id(`hrcontract_${key}`);
  const hrLeavePolicyId = id(`hrpolicy_${key}`);
  const hrLeaveApplicationId = id(`hrleave_${key}`);
  const hrShiftId = id(`hrshift_${key}`);
  const hrEmployeeAttendanceId = id(`hratt_${key}`);
  // Phase-9.3 hostel IDs (deterministic so cleanup is exact). The append-only
  // hostel_check_events is NOT seeded here (self-contained case).
  const hostelBuildingId = id(`hbuilding_${key}`);
  const hostelRoomId = id(`hroom_${key}`);
  const hostelAllocationId = id(`halloc_${key}`);
  const hostelLeaveId = id(`hleave_${key}`);
  const hostelMaintenanceId = id(`hmaint_${key}`);
  // Phase-9.4 transport IDs (deterministic so cleanup is exact). No append-only
  // transport table this phase, so all eight are in the generic loop.
  const transportVehicleId = id(`tveh_${key}`);
  const transportDriverId = id(`tdrv_${key}`);
  const transportRouteId = id(`trt_${key}`);
  const transportStopId = id(`tstop_${key}`);
  const transportAssignmentId = id(`tasg_${key}`);
  const transportEnrollmentId = id(`tenr_${key}`);
  const transportMaintenanceId = id(`tmnt_${key}`);
  const transportScheduleId = id(`tsch_${key}`);
  // Phase-9.5 inventory IDs (deterministic so cleanup is exact). All nine tables
  // are seeded; the disposal is on a SECOND disposable asset.
  const inventoryCategoryId = id(`icat_${key}`);
  const inventoryAssetId = id(`iasset_${key}`);
  const inventoryStockItemId = id(`istock_${key}`);
  const inventoryMaintenanceId = id(`imnt_${key}`);
  const inventoryAuditSessionId = id(`iaud_${key}`);
  const inventoryCustodyTransferId = id(`ixfer_${key}`);
  const inventoryStockMovementId = id(`imov_${key}`);
  const inventoryAuditLineId = id(`iline_${key}`);
  const inventoryDisposableAssetId = id(`idasset_${key}`);
  const inventoryDisposalId = id(`idisp_${key}`);
  // Phase-9.6 service-requests IDs (deterministic so cleanup is exact). All five
  // tables are seeded: a type, one field definition, a request (status OPEN so
  // the foreign-parent tests have a clean non-terminal parent), an activity row,
  // and a feedback row (the request is left OPEN but feedback only forbids
  // UPDATE/DELETE, not its state, so the fixture row is still insertable via
  // adminClient).
  const serviceRequestTypeId = id(`srtype_${key}`);
  const serviceRequestFieldId = id(`srfield_${key}`);
  const serviceRequestId = id(`srreq_${key}`);
  const serviceRequestActivityId = id(`sract_${key}`);
  const serviceRequestFeedbackId = id(`srfb_${key}`);
  // Phase-9.7 document-management IDs (deterministic so cleanup is exact). All
  // six tables are seeded: a retention policy, a document (ACTIVE, owner = the
  // seeded user), a version (storageKey is a STRING ONLY "<inst>/<doc>/<ver>" —
  // NO blob upload), a user-grant on the seeded doc, and an access-log row
  // (DOWNLOAD_URL_MINTED, versionId = the seeded version-id string, NOT NULL).
  const documentRetentionPolicyId = id(`drp_${key}`);
  const documentId = id(`doc_${key}`);
  const documentVersionId = id(`dver_${key}`);
  const documentAccessGrantId = id(`dgrant_${key}`);
  const documentAccessLogId = id(`dlog_${key}`);
  const noticeId = id(`notice_${key}`);
  const noticeRecipientId = id(`nrec_${key}`);
  const noticeAttachmentId = id(`natt_${key}`);
  const guardianUserId = id(`guser_${key}`);
  const guardianProfileId = id(`gprof_${key}`);
  const guardianLinkId = id(`glink_${key}`);
  const guardianSettingsId = id(`gset_${key}`);
  const guardianOverdueAlertId = id(`galert_${key}`);

  await adminClient.institution.create({
    data: {
      id: institutionId,
      name: `${PREFIX}Institution ${key}`,
      code: id(`CODE_${key}`),
    },
  });

  await adminClient.department.create({
    data: { id: departmentId, name: `${PREFIX}Dept ${key}`, code: id(`D_${key}`), institutionId },
  });

  await adminClient.user.create({
    data: {
      id: userId,
      email: `${PREFIX.toLowerCase()}${key.toLowerCase()}@example.test`,
      role: "STUDENT",
      institutionId,
    },
  });

  await adminClient.studentProfile.create({
    data: {
      id: studentProfileId,
      userId,
      institutionId,
      enrollmentNo: id(`ENR_${key}`),
      name: `${PREFIX}Student ${key}`,
      departmentId,
      program: "TEST",
      semester: 1,
      // FEAT-003: the generalized columns — status defaults ACTIVE at the DB,
      // set explicitly here so the escape seed exercises the generalized row
      // shape (the structured session/term/program links are set below, after
      // those parents exist).
      status: "ACTIVE",
    },
  });

  await adminClient.exitReason.create({
    data: { id: reasonId, label: `${PREFIX}Reason ${key}`, institutionId },
  });

  await adminClient.gate.create({
    data: { id: gateId, name: `${PREFIX}Gate ${key}`, institutionId },
  });

  await adminClient.gatePass.create({
    data: {
      id: gatePassId,
      passNumber: id(`PASS_${key}`),
      institutionId,
      studentId: studentProfileId,
      reasonId,
      requestedExit: new Date(),
      expectedReturn: new Date(Date.now() + 3600_000),
    },
  });

  // Membership + membership-role (the B-2 tenant-owned RBAC tables). The
  // membership-role binds to the global STUDENT template role (institutionId
  // null, seeded by the identity_rbac_b2 migration / seed). Created via the
  // RLS-bypassing adminClient so the read-escape test can later prove the
  // campass_app client CANNOT see the other tenant's row.
  const studentTemplateRole = await adminClient.role.findFirst({
    where: { key: "STUDENT", institutionId: null },
    select: { id: true },
  });
  if (!studentTemplateRole) {
    throw new Error(
      "STUDENT template role not found — run the identity_rbac_b2 migration + seed before the escape suite",
    );
  }

  await adminClient.institutionMembership.create({
    data: { id: membershipId, userId, institutionId, membershipStatus: "ACTIVE" },
  });

  await adminClient.membershipRole.create({
    data: {
      id: membershipRoleId,
      membershipId,
      roleId: studentTemplateRole.id,
      institutionId,
    },
  });

  // The new tenant-owned module-system table. Seeded via the RLS-bypassing
  // adminClient so the read-escape test can later prove the campass_app client
  // CANNOT see the other tenant's row.
  await adminClient.institutionModule.create({
    data: {
      id: institutionModuleId,
      institutionId,
      moduleKey: "campus_movement",
      state: "ACTIVE",
      entitledAt: new Date(),
      activatedAt: new Date(),
    },
  });

  // FEAT-003 academics tenant-owned tables (design §10.1). Seeded via the
  // RLS-bypassing adminClient so the read-escape tests can later prove the
  // campass_app client CANNOT see the other tenant's rows. A session (+1 term),
  // a program under the seeded department, and ONE department-scoped calendar
  // entry are created. The append-only academic_calendar_day_revisions table is
  // deliberately NOT seeded here (the BEFORE UPDATE OR DELETE trigger blocks even
  // adminClient in the shared teardown — exactly the audit_events precedent); its
  // escape behaviour is covered by the self-contained calendar-revision test.
  const sessionStart = new Date("2026-07-01T00:00:00.000Z");
  const sessionEnd = new Date("2027-06-30T00:00:00.000Z");

  await adminClient.academicSession.create({
    data: {
      id: academicSessionId,
      institutionId,
      name: `${PREFIX}Session ${key}`,
      structureType: "SEMESTER",
      status: "UPCOMING",
      startDate: sessionStart,
      endDate: sessionEnd,
    },
  });

  await adminClient.academicTerm.create({
    data: {
      id: academicTermId,
      institutionId,
      academicSessionId,
      name: `${PREFIX}Term ${key}`,
      ordinal: 1,
      status: "UPCOMING",
      startDate: sessionStart,
      endDate: new Date("2026-12-31T00:00:00.000Z"),
    },
  });

  await adminClient.program.create({
    data: {
      id: programId,
      institutionId,
      departmentId,
      name: `${PREFIX}Program ${key}`,
      code: id(`PROG_${key}`),
      duration: 6,
      durationUnit: "TERMS",
    },
  });

  await adminClient.academicCalendarDay.create({
    data: {
      id: calendarDayId,
      institutionId,
      date: new Date("2026-09-01T00:00:00.000Z"),
      dayType: "EXAM_DAY",
      note: `${PREFIX}dept-scoped ${key}`,
      departmentId,
      academicSessionId,
    },
  });

  // Now the session/term/program exist, link the generalized studentProfile row
  // to them (optional structured links — design §3.4). This proves the escape
  // seed exercises a FULLY-populated generalized row (status + all three links),
  // not just the additive-nullable default state.
  await adminClient.studentProfile.update({
    where: { id: studentProfileId },
    data: { programId, academicSessionId, currentTermId: academicTermId },
  });

  // FEAT-003 student_documents (standard RLS pair). Seeded via the RLS-bypassing
  // adminClient, a child of the seeded studentProfile (composite same-tenant FK
  // is ON DELETE RESTRICT), so the read/spoofed-write/foreign-parent escape
  // tests can later prove campass_app CANNOT see or forge the other tenant's row.
  await adminClient.studentDocument.create({
    data: {
      id: studentDocumentId,
      institutionId,
      studentProfileId,
      kind: "ID_PROOF",
      title: `${PREFIX}Doc ${key}`,
      storageKey: id(`store_${key}`),
      uploadedByUserId: userId,
    },
  });

  // FEAT-004 Phase-3 classes MUTABLE tables (design §6). Seeded via the
  // RLS-bypassing adminClient, in child-safe order so the RESTRICT composite FKs
  // are satisfied: course -> subject; section; faculty user -> faculty_profile;
  // faculty_assignment; timetable; scheduled_class; enrollment referencing the
  // ALREADY-seeded studentProfile (no second student — the enrollment proves the
  // single-identity composite FK). schedule_revisions is DELIBERATELY NOT seeded
  // here — its BEFORE UPDATE OR DELETE trigger blocks even adminClient in the
  // shared teardown (the audit_events / student_profile_history precedent); its
  // escape behaviour is covered by the self-contained append-only case.
  await adminClient.course.create({
    data: {
      id: courseId,
      institutionId,
      programId,
      academicTermId,
      name: `${PREFIX}Course ${key}`,
      code: id(`COURSE_${key}`),
      status: "ACTIVE",
    },
  });

  await adminClient.subject.create({
    data: {
      id: subjectId,
      institutionId,
      courseId,
      name: `${PREFIX}Subject ${key}`,
      code: id(`SUBJ_${key}`),
      credits: 4,
      contactHoursPerWeek: 4,
      status: "ACTIVE",
    },
  });

  await adminClient.classSection.create({
    data: {
      id: classSectionId,
      institutionId,
      programId,
      academicSessionId,
      academicTermId,
      label: `${PREFIX}${key}`,
      capacity: 60,
      status: "ACTIVE",
    },
  });

  // A dedicated faculty user so faculty_profiles(userId) unique is not consumed
  // by the already-seeded student user. The composite FK is to users(id,
  // institutionId), so this user lives in the same tenant.
  await adminClient.user.create({
    data: {
      id: facultyUserId,
      email: `${PREFIX.toLowerCase()}fac_${key.toLowerCase()}@example.test`,
      role: "GUARD", // inert non-actor legacy value for a pure-faculty user (design A3)
      institutionId,
    },
  });

  await adminClient.facultyProfile.create({
    data: {
      id: facultyProfileId,
      institutionId,
      userId: facultyUserId,
      name: `${PREFIX}Faculty ${key}`,
      departmentId,
      status: "ACTIVE",
    },
  });

  await adminClient.facultyAssignment.create({
    data: {
      id: facultyAssignmentId,
      institutionId,
      facultyId: facultyProfileId,
      subjectId,
      classSectionId,
      academicTermId,
      role: "PRIMARY",
      status: "ACTIVE",
    },
  });

  await adminClient.timetable.create({
    data: {
      id: timetableId,
      institutionId,
      academicTermId,
      name: `${PREFIX}Timetable ${key}`,
      status: "PUBLISHED",
      publishedAt: new Date(),
    },
  });

  await adminClient.scheduledClass.create({
    data: {
      id: scheduledClassId,
      institutionId,
      timetableId,
      classSectionId,
      subjectId,
      facultyId: facultyProfileId,
      academicTermId,
      room: id(`R_${key}`),
      dayOfWeek: "MON",
      startTime: 540,
      endTime: 600,
      status: "SCHEDULED",
    },
  });

  // Enrollment references the ALREADY-seeded studentProfile (single identity —
  // the composite same-tenant FK forbids enrolling another tenant's student).
  await adminClient.classEnrollment.create({
    data: {
      id: classEnrollmentId,
      institutionId,
      classSectionId,
      studentId: studentProfileId,
      status: "ENROLLED",
    },
  });

  // Phase-4 attendance MUTABLE tables (design §9). Seeded via the RLS-bypassing
  // adminClient, child-safe after scheduled_classes/enrollments: session (against
  // the seeded scheduledClass + academicTerm, a MON date) -> record (the seeded
  // studentProfile) -> one PENDING correction on that record.
  // attendance_record_history is DELIBERATELY NOT seeded here — its BEFORE UPDATE
  // OR DELETE trigger blocks even adminClient in the shared teardown (the
  // schedule_revisions / audit_events precedent); its append-only behaviour is
  // proven by the self-contained case.
  await adminClient.attendanceSession.create({
    data: {
      id: attendanceSessionId,
      institutionId,
      scheduledClassId,
      academicTermId,
      date: new Date("2026-11-02T00:00:00.000Z"), // a Monday (matches the MON slot)
      status: "FINALIZED",
      markedByFacultyId: facultyProfileId,
      submittedAt: new Date(),
      finalizedAt: new Date(),
    },
  });

  await adminClient.attendanceRecord.create({
    data: {
      id: attendanceRecordId,
      institutionId,
      attendanceSessionId,
      studentId: studentProfileId,
      status: "PRESENT",
    },
  });

  await adminClient.attendanceCorrection.create({
    data: {
      id: attendanceCorrectionId,
      institutionId,
      attendanceRecordId,
      requestedByUserId: facultyUserId,
      reason: `${PREFIX}correction ${key}`,
      requestedStatus: "ABSENT",
      priorStatus: "PRESENT",
      reviewStatus: "PENDING",
    },
  });

  // Phase-5 library tables (design §3). Seeded via the RLS-bypassing adminClient
  // in child-safe order: a title, two copies (one flipped ISSUED for the loan,
  // one left AVAILABLE), one ACTIVE loan on the issued copy referencing the
  // ALREADY-seeded studentProfile (the single-identity composite FK), one PENDING
  // reservation of the title by that same student, and one PENDING OVERDUE fine
  // on the loan. All five tables use the standard RLS pair, so the read /
  // spoofed-write / foreign-parent escape tests can prove campass_app cannot see
  // or forge the other tenant's rows. No append-only library table exists this
  // phase, so none is excluded from the generic seed/cleanup loop.
  await adminClient.bookTitle.create({
    data: {
      id: bookTitleId,
      institutionId,
      title: `${PREFIX}Title ${key}`,
      author: `${PREFIX}Author ${key}`,
      status: "ACTIVE",
    },
  });

  await adminClient.bookCopy.create({
    data: {
      id: bookCopyId,
      institutionId,
      bookTitleId,
      accessionNumber: id(`ACC_${key}`),
      status: "ISSUED", // on the seeded ACTIVE loan below
      condition: "GOOD",
    },
  });

  await adminClient.bookCopy.create({
    data: {
      id: bookCopyReservedId,
      institutionId,
      bookTitleId,
      accessionNumber: id(`ACCR_${key}`),
      status: "AVAILABLE",
      condition: "GOOD",
    },
  });

  await adminClient.libraryLoan.create({
    data: {
      id: libraryLoanId,
      institutionId,
      bookCopyId,
      studentId: studentProfileId,
      issuedByUserId: userId,
      issueDate: new Date("2026-11-01T00:00:00.000Z"),
      dueDate: new Date("2026-11-15T00:00:00.000Z"),
      status: "ACTIVE",
    },
  });

  await adminClient.bookReservation.create({
    data: {
      id: bookReservationId,
      institutionId,
      bookTitleId,
      studentId: studentProfileId,
      queuePosition: 1,
      status: "PENDING",
    },
  });

  await adminClient.libraryFine.create({
    data: {
      id: libraryFineId,
      institutionId,
      studentId: studentProfileId,
      libraryLoanId,
      amount: "5.00",
      reason: "OVERDUE",
      status: "PENDING",
    },
  });

  // Phase-6 admissions MUTABLE tables (design §5). Seeded via the RLS-bypassing
  // adminClient in child-safe order so the RESTRICT composite FKs are satisfied:
  // campaign (targets the seeded program + session) -> campaign_program join ->
  // application (the seeded applicant user + program) -> document; a live ISSUED
  // offer on the application; an enrollment referencing the ALREADY-seeded
  // studentProfile + session (the single-identity composite FK). The append-only
  // application_reviews table is DELIBERATELY NOT seeded here — its BEFORE UPDATE
  // OR DELETE trigger blocks even adminClient in the shared teardown (the
  // schedule_revisions / audit_events precedent); its escape behaviour is covered
  // by the self-contained append-only case.
  await adminClient.admissionCampaign.create({
    data: {
      id: admissionCampaignId,
      institutionId,
      name: `${PREFIX}Campaign ${key}`,
      status: "OPEN",
      intakeSessionId: academicSessionId,
      targetProgramId: programId,
      config: { requiredFields: [], requiredDocTypes: [] },
    },
  });

  await adminClient.admissionCampaignProgram.create({
    data: {
      id: admissionCampaignProgramId,
      institutionId,
      campaignId: admissionCampaignId,
      programId,
    },
  });

  await adminClient.application.create({
    data: {
      id: applicationId,
      institutionId,
      campaignId: admissionCampaignId,
      applicantUserId: userId,
      programId,
      status: "ELIGIBLE",
      applicationNumber: id(`APPNO_${key}`),
      formData: { fullName: `${PREFIX}Applicant ${key}` },
    },
  });

  await adminClient.applicationDocument.create({
    data: {
      id: applicationDocumentId,
      institutionId,
      applicationId,
      docType: "TRANSCRIPT",
      reference: id(`ref_${key}`),
    },
  });

  await adminClient.admissionOffer.create({
    data: {
      id: admissionOfferId,
      institutionId,
      applicationId,
      offeredProgramId: programId,
      status: "ISSUED",
    },
  });

  await adminClient.enrollment.create({
    data: {
      id: enrollmentId,
      institutionId,
      applicationId,
      studentProfileId,
      academicSessionId,
      enrolledByUserId: userId,
    },
  });

  // FEAT-004 Phase-7 fees MUTABLE/GUARDED tables (design §D.2). Seeded via the
  // RLS-bypassing adminClient in child-safe order so the RESTRICT composite FKs
  // are satisfied: structure -> component; a StudentCharge referencing the
  // ALREADY-seeded studentProfile (single-identity composite FK) + the structure
  // + component; a payment_transactions CREATED row (non-terminal) referencing
  // the same student, carrying targetChargeIds = [the charge]. The three fully
  // append-only tables (payment_allocations, receipts, processed_webhook_events)
  // are DELIBERATELY NOT seeded here — their BEFORE UPDATE OR DELETE trigger
  // blocks even adminClient in the shared teardown; their append-only behaviour
  // is proven by the self-contained cases. The CREATED payment_transactions row
  // and the PENDING student_charge are deletable in teardown only with their
  // column-guard triggers disabled (those triggers forbid DELETE
  // unconditionally), so teardown does that dance (the audit_events precedent).
  await adminClient.feeStructure.create({
    data: {
      id: feeStructureId,
      institutionId,
      name: `${PREFIX}Fee Structure ${key}`,
      status: "ACTIVE",
      programId,
      academicSessionId,
    },
  });

  await adminClient.feeComponent.create({
    data: {
      id: feeComponentId,
      institutionId,
      feeStructureId,
      category: "TUITION",
      amountPaise: 5000000n, // ₹50,000
      currency: "INR",
    },
  });

  await adminClient.studentCharge.create({
    data: {
      id: studentChargeId,
      institutionId,
      studentId: studentProfileId,
      feeStructureId,
      feeComponentId,
      category: "TUITION",
      amountPaise: 5000000n,
      currency: "INR",
      description: `${PREFIX}Tuition ${key}`,
      status: "PENDING",
      postedByUserId: userId,
    },
  });

  await adminClient.paymentTransaction.create({
    data: {
      id: paymentTransactionId,
      institutionId,
      studentId: studentProfileId,
      amountPaise: 5000000n,
      currency: "INR",
      status: "CREATED", // non-terminal; teardown deletes it with the guard trigger disabled
      razorpayOrderId: id(`order_${key}`),
      targetChargeIds: [studentChargeId],
      initiatedByUserId: userId,
    },
  });

  // Phase-7 fees slice 7.1 MUTABLE/GUARDED tables (design §E.1/§E.2). A
  // ConcessionDefinition (standard pair) and a Refund (REQUESTED, razorpayRefundId
  // NULL, unique idempotencyKey per tenant) referencing the seeded CREATED
  // payment_transactions row (the composite same-tenant FK only requires same
  // tenant, not a CAPTURED status). The four INSERT-only ledger tables are NOT
  // seeded here (their triggers block the shared teardown). The refunds_guard
  // forbids DELETE, so teardown disables it within a scoped trigger-disable.
  await adminClient.concessionDefinition.create({
    data: {
      id: concessionDefinitionId,
      institutionId,
      name: `${PREFIX}Concession ${key}`,
      type: "FIXED",
      amountPaise: 1000000n, // ₹10,000
      scope: "PER_STUDENT",
      status: "ACTIVE",
    },
  });

  await adminClient.refund.create({
    data: {
      id: refundId,
      institutionId,
      paymentTransactionId,
      studentId: studentProfileId,
      amountPaise: 1000000n,
      currency: "INR",
      status: "REQUESTED",
      reason: `${PREFIX}seed refund ${key}`,
      idempotencyKey: id(`idem_${key}`),
      approvedByUserId: userId,
    },
  });

  // Phase-8 exams MUTABLE/GUARDED tables (design §7). Seeded via the
  // RLS-bypassing adminClient in child-safe RESTRICT order against the
  // ALREADY-seeded session/term/program/subject/student: examination ->
  // grading_scheme -> grade_band -> exam_schedule (on the seeded subject) ->
  // assessment (on the seeded subject) -> candidate (the seeded studentProfile,
  // single-identity composite FK) -> marks_record (on that candidate +
  // assessment). The three INSERT-only tables are NOT seeded here (their triggers
  // block the shared teardown). examinations + marks_records carry column-guard
  // triggers that forbid DELETE unconditionally, so teardown disables them.
  await adminClient.examination.create({
    data: {
      id: examinationId,
      institutionId,
      academicSessionId,
      academicTermId,
      programId,
      name: `${PREFIX}Exam ${key}`,
      type: "MIDTERM",
      status: "MARKS_OPEN",
      createdByUserId: userId,
    },
  });

  await adminClient.gradingScheme.create({
    data: {
      id: examGradingSchemeId,
      institutionId,
      name: `${PREFIX}Scheme ${key}`,
      isActive: true,
      createdByUserId: userId,
    },
  });

  await adminClient.gradeBand.create({
    data: {
      id: gradeBandId,
      institutionId,
      gradingSchemeId: examGradingSchemeId,
      minPercentBps: 0,
      maxPercentBps: 10000,
      gradeLabel: "A",
      gradePoints: 1000,
      isPassing: true,
      ordinal: 0,
    },
  });

  await adminClient.examSchedule.create({
    data: {
      id: examScheduleId,
      institutionId,
      examId: examinationId,
      subjectId,
      room: id(`ROOM_${key}`),
      roomCapacity: 30,
      startsAt: new Date("2026-12-01T09:00:00.000Z"),
      endsAt: new Date("2026-12-01T12:00:00.000Z"),
    },
  });

  await adminClient.assessment.create({
    data: {
      id: assessmentId,
      institutionId,
      examId: examinationId,
      subjectId,
      name: "FINAL",
      maxMarks: 100,
      weight: 100,
    },
  });

  await adminClient.candidate.create({
    data: {
      id: candidateId,
      institutionId,
      examId: examinationId,
      studentId: studentProfileId,
    },
  });

  await adminClient.marksRecord.create({
    data: {
      id: marksRecordId,
      institutionId,
      examId: examinationId,
      assessmentId,
      candidateId,
      studentId: studentProfileId,
      marks: 80,
      enteredByUserId: userId,
    },
  });

  // Phase-8 slice 8.2: a result_publications header (the frozen provenance a
  // reeval_request contests) + the reeval_request itself (column-guard class).
  // result_publications is seeded via adminClient (it is INSERT-only for
  // campass_app; in 8.2 its column guard additionally permits PUBLISHED->
  // SUPERSEDED). The reeval row is REQUESTED, referencing the seeded candidate +
  // the publication for sourcePublicationId.
  await adminClient.resultPublication.create({
    data: {
      id: resultPublicationId,
      institutionId,
      examId: examinationId,
      version: 1,
      status: "PUBLISHED",
      gradingSchemeId: examGradingSchemeId,
      publishedByUserId: userId,
    },
  });

  await adminClient.reevalRequest.create({
    data: {
      id: reevalRequestId,
      institutionId,
      examId: examinationId,
      candidateId,
      studentId: studentProfileId,
      subjectId,
      sourcePublicationId: resultPublicationId,
      status: "REQUESTED",
      studentReason: `${PREFIX}reeval reason ${key}`,
      requestedByUserId: userId,
    },
  });

  // Phase-9.1 Faculty Management MUTABLE tables (design §B.2). Seeded via the
  // RLS-bypassing adminClient, children of the ALREADY-seeded facultyProfile +
  // academicTerm: a qualification, the one-per-institution workload policy, and a
  // workload row for the seeded faculty + term. The append-only
  // faculty_teaching_history is DELIBERATELY NOT seeded here (its trigger blocks
  // the shared teardown); its append-only behaviour is proven by the
  // self-contained case.
  await adminClient.facultyQualification.create({
    data: {
      id: facultyQualificationId,
      institutionId,
      facultyId: facultyProfileId,
      kind: "DEGREE",
      title: `${PREFIX}M.Tech ${key}`,
      createdByUserId: userId,
    },
  });

  await adminClient.facultyWorkloadPolicy.create({
    data: {
      id: facultyWorkloadPolicyId,
      institutionId,
      maxWeeklyHours: 40,
      updatedByUserId: userId,
    },
  });

  await adminClient.facultyWorkload.create({
    data: {
      id: facultyWorkloadId,
      institutionId,
      facultyId: facultyProfileId,
      academicTermId,
      teachingHours: 4,
      nonTeachingHours: 0,
      totalHours: 4,
      overAllocated: false,
      updatedByUserId: userId,
    },
  });

  // Phase-9.2 HR Management MUTABLE/GUARDED tables (design §10). Seeded via the
  // RLS-bypassing adminClient in child-safe order so the RESTRICT composite FKs
  // are satisfied: a dedicated HR user -> employee (references that user +
  // department) -> contract (ACTIVE, column-guard class) -> leave-policy ->
  // leave-application (REQUESTED, column-guard class) -> shift -> attendance
  // (references the employee + shift). hr_employee_attendance_history is
  // DELIBERATELY NOT seeded here — its BEFORE UPDATE OR DELETE trigger blocks even
  // adminClient in the shared teardown (the faculty_teaching_history /
  // marks_record_history precedent); its escape behaviour is covered by the
  // self-contained append-only case. The hr_contracts + hr_leave_applications
  // column-guard triggers forbid DELETE unconditionally, so those two are deleted
  // in teardown within a scoped trigger-disable (the examinations / marks_records
  // dance).
  await adminClient.user.create({
    data: {
      id: hrUserId,
      email: `${PREFIX.toLowerCase()}hr_${key.toLowerCase()}@example.test`,
      role: "GUARD", // inert non-actor legacy value for a pure-HR user
      institutionId,
    },
  });

  await adminClient.hrEmployee.create({
    data: {
      id: hrEmployeeId,
      institutionId,
      userId: hrUserId,
      employeeNo: id(`EMPNO_${key}`),
      employmentType: "PERMANENT",
      departmentId,
      joiningDate: new Date("2026-01-01T00:00:00.000Z"),
      status: "ACTIVE",
      createdByUserId: userId,
      updatedByUserId: userId,
    },
  });

  await adminClient.hrContract.create({
    data: {
      id: hrContractId,
      institutionId,
      employeeId: hrEmployeeId,
      contractType: "PERMANENT",
      startDate: new Date("2026-01-01T00:00:00.000Z"),
      salaryAmount: 5000000n,
      currency: "INR",
      status: "ACTIVE",
      createdByUserId: userId,
    },
  });

  // Phase-9.3 Hostel Management MUTABLE/GUARDED tables (design §B.2). Seeded via
  // the RLS-bypassing adminClient in child-safe order: building -> room (AVAILABLE,
  // capacity 1 so the escape seed row is a single-seat room) -> ACTIVE allocation
  // on the ALREADY-seeded studentProfile -> leave -> maintenance. The append-only
  // hostel_check_events is DELIBERATELY NOT seeded here (its trigger blocks the
  // shared teardown); its append-only behaviour is proven by the self-contained
  // case. The three column-guard tables forbid DELETE, so teardown removes them
  // within a scoped trigger-disable.
  await adminClient.hostelBuilding.create({
    data: {
      id: hostelBuildingId,
      institutionId,
      name: `${PREFIX}Building ${key}`,
      type: "BOYS",
      createdByUserId: userId,
    },
  });

  await adminClient.hrLeavePolicy.create({
    data: {
      id: hrLeavePolicyId,
      institutionId,
      leaveType: "CASUAL",
      annualQuotaDays: 12,
      accrualRule: "ANNUAL_LUMP_SUM",
      active: true,
      updatedByUserId: userId,
    },
  });

  await adminClient.hrLeaveApplication.create({
    data: {
      id: hrLeaveApplicationId,
      institutionId,
      employeeId: hrEmployeeId,
      leaveType: "CASUAL",
      startDate: new Date("2026-03-01T00:00:00.000Z"),
      endDate: new Date("2026-03-02T00:00:00.000Z"),
      days: 2,
      periodYear: 2026,
      reason: `${PREFIX}seed leave ${key}`,
      status: "REQUESTED",
    },
  });

  await adminClient.hrShift.create({
    data: {
      id: hrShiftId,
      institutionId,
      name: `${PREFIX}Shift ${key}`,
      startMinute: 540,
      endMinute: 1020,
      active: true,
      updatedByUserId: userId,
    },
  });

  await adminClient.hrEmployeeAttendance.create({
    data: {
      id: hrEmployeeAttendanceId,
      institutionId,
      employeeId: hrEmployeeId,
      attendanceDate: new Date("2026-02-02T00:00:00.000Z"),
      status: "PRESENT",
      source: "MANUAL",
      shiftId: hrShiftId,
      recordedByUserId: userId,
    },
  });

  await adminClient.hostelRoom.create({
    data: {
      id: hostelRoomId,
      institutionId,
      buildingId: hostelBuildingId,
      roomNumber: id(`RM_${key}`),
      capacity: 1,
      status: "AVAILABLE",
      createdByUserId: userId,
    },
  });

  await adminClient.hostelRoomAllocation.create({
    data: {
      id: hostelAllocationId,
      institutionId,
      roomId: hostelRoomId,
      studentId: studentProfileId,
      status: "ACTIVE",
      allocatedAt: new Date("2026-11-01T00:00:00.000Z"),
      allocatedByUserId: userId,
    },
  });

  await adminClient.hostelLeaveApplication.create({
    data: {
      id: hostelLeaveId,
      institutionId,
      studentId: studentProfileId,
      fromDate: new Date("2026-12-20T00:00:00.000Z"),
      toDate: new Date("2026-12-27T00:00:00.000Z"),
      reason: `${PREFIX}home visit ${key}`,
      status: "REQUESTED",
      appliedByUserId: userId,
    },
  });

  await adminClient.hostelMaintenanceRequest.create({
    data: {
      id: hostelMaintenanceId,
      institutionId,
      roomId: hostelRoomId,
      issue: `${PREFIX}leaking tap ${key}`,
      status: "OPEN",
      reportedByUserId: userId,
    },
  });

  // Phase-9.4 Transport Management MUTABLE tables (design §B.1). Seeded via the
  // RLS-bypassing adminClient in child-safe order so the RESTRICT composite FKs
  // are satisfied: vehicle (seatCapacity >= 1) -> driver -> route -> stop ->
  // ACTIVE assignment (route+vehicle+driver) -> ACTIVE enrollment on the
  // ALREADY-seeded studentProfile (+ the seeded stop, single-identity composite
  // FK) -> maintenance request (reportedByUserId is the creator actor — there is
  // NO createdByUserId) -> schedule. ALL EIGHT tables are mutable this phase
  // (NO append-only transport table), so every one is in the generic seed/cleanup
  // loop — none is excluded. The three column-guard tables (assignments /
  // enrollments / maintenance) forbid DELETE unconditionally, so teardown removes
  // them within a scoped trigger-disable (the examinations/marks_records dance).
  await adminClient.transportVehicle.create({
    data: {
      id: transportVehicleId,
      institutionId,
      registrationNo: id(`REG_${key}`),
      type: "BUS",
      seatCapacity: 40,
      status: "ACTIVE",
      createdByUserId: userId,
    },
  });

  await adminClient.transportDriver.create({
    data: {
      id: transportDriverId,
      institutionId,
      name: `${PREFIX}Driver ${key}`,
      licenseNo: id(`LIC_${key}`),
      status: "ACTIVE",
      createdByUserId: userId,
    },
  });

  await adminClient.transportRoute.create({
    data: {
      id: transportRouteId,
      institutionId,
      name: `${PREFIX}Route ${key}`,
      code: id(`RTCODE_${key}`),
      status: "ACTIVE",
      feeAmount: 150000, // ₹1,500 (int paise)
      createdByUserId: userId,
    },
  });

  await adminClient.transportRouteStop.create({
    data: {
      id: transportStopId,
      institutionId,
      routeId: transportRouteId,
      name: `${PREFIX}Stop ${key}`,
      sequence: 1,
      createdByUserId: userId,
    },
  });

  await adminClient.transportRouteAssignment.create({
    data: {
      id: transportAssignmentId,
      institutionId,
      routeId: transportRouteId,
      vehicleId: transportVehicleId,
      driverId: transportDriverId,
      effectiveFrom: new Date("2026-11-01T00:00:00.000Z"),
      status: "ACTIVE",
      createdByUserId: userId,
    },
  });

  await adminClient.transportEnrollment.create({
    data: {
      id: transportEnrollmentId,
      institutionId,
      studentId: studentProfileId,
      routeId: transportRouteId,
      stopId: transportStopId,
      status: "ACTIVE",
      enrolledAt: new Date("2026-11-02T00:00:00.000Z"),
      createdByUserId: userId,
    },
  });

  await adminClient.transportVehicleMaintenanceRequest.create({
    data: {
      id: transportMaintenanceId,
      institutionId,
      vehicleId: transportVehicleId,
      issue: `${PREFIX}brake check ${key}`,
      status: "OPEN",
      reportedByUserId: userId,
    },
  });

  await adminClient.transportRouteSchedule.create({
    data: {
      id: transportScheduleId,
      institutionId,
      routeId: transportRouteId,
      stopId: transportStopId,
      dayOfWeek: "MON",
      departureTime: 480, // 08:00
      arrivalTime: 540, // 09:00
      createdByUserId: userId,
    },
  });

  // Phase-9.5 Inventory & Assets Management tables (design §B.1). Seeded via the
  // RLS-bypassing adminClient in child-safe order so the RESTRICT composite FKs
  // are satisfied: category (CONSUMABLE) -> asset (live) + stock_item; a custody
  // transfer, a stock movement (RECEIPT, balanceAfter 10), and an audit
  // session+line on that asset; a maintenance request on the live asset (OPEN,
  // priorAssetStatus IN_STORE — the asset stays IN_STORE in the fixture so the
  // foreign-parent tests have a clean non-terminal parent; we do NOT flip it to
  // IN_MAINTENANCE here since the handler coupling is proven by the behavioral
  // suite); and a SECOND disposable asset with one disposal row (so the disposals
  // fixture does not drive the live asset terminal). The four append-only tables
  // (custody_transfers, stock_movements, audit_lines, disposals) only block
  // UPDATE/DELETE, so adminClient can INSERT them here and delete them in
  // teardown within a scoped trigger-disable.
  await adminClient.inventoryAssetCategory.create({
    data: {
      id: inventoryCategoryId,
      institutionId,
      name: `${PREFIX}Category ${key}`,
      code: id(`ICODE_${key}`),
      kind: "CONSUMABLE",
      createdByUserId: userId,
    },
  });

  await adminClient.inventoryAsset.create({
    data: {
      id: inventoryAssetId,
      institutionId,
      assetTag: id(`ITAG_${key}`),
      name: `${PREFIX}Asset ${key}`,
      categoryId: inventoryCategoryId,
      status: "IN_STORE",
      createdByUserId: userId,
    },
  });

  await adminClient.inventoryStockItem.create({
    data: {
      id: inventoryStockItemId,
      institutionId,
      assetId: inventoryAssetId,
      onHandQuantity: 10,
      createdByUserId: userId,
    },
  });

  await adminClient.inventoryCustodyTransfer.create({
    data: {
      id: inventoryCustodyTransferId,
      institutionId,
      assetId: inventoryAssetId,
      toUserId: userId,
      transferredAt: new Date("2027-01-15T00:00:00.000Z"),
      reason: `${PREFIX}handover ${key}`,
      actorUserId: userId,
    },
  });

  await adminClient.inventoryStockMovement.create({
    data: {
      id: inventoryStockMovementId,
      institutionId,
      stockItemId: inventoryStockItemId,
      assetId: inventoryAssetId,
      kind: "RECEIPT",
      quantity: 10,
      balanceAfter: 10,
      actorUserId: userId,
    },
  });

  await adminClient.inventoryMaintenanceRequest.create({
    data: {
      id: inventoryMaintenanceId,
      institutionId,
      assetId: inventoryAssetId,
      issue: `${PREFIX}service ${key}`,
      status: "OPEN",
      priorAssetStatus: "IN_STORE",
      reportedByUserId: userId,
    },
  });

  await adminClient.inventoryAuditSession.create({
    data: {
      id: inventoryAuditSessionId,
      institutionId,
      name: `${PREFIX}Stock-take ${key}`,
      status: "OPEN",
      createdByUserId: userId,
    },
  });

  await adminClient.inventoryAuditLine.create({
    data: {
      id: inventoryAuditLineId,
      institutionId,
      sessionId: inventoryAuditSessionId,
      stockItemId: inventoryStockItemId,
      expectedQuantity: 10,
      foundQuantity: 10,
      discrepancy: 0,
      actorUserId: userId,
    },
  });

  // A SECOND disposable asset (same category) carrying the one disposal row, so
  // the disposals fixture does not touch the live asset's status.
  await adminClient.inventoryAsset.create({
    data: {
      id: inventoryDisposableAssetId,
      institutionId,
      assetTag: id(`IDTAG_${key}`),
      name: `${PREFIX}Disposable Asset ${key}`,
      categoryId: inventoryCategoryId,
      status: "DISPOSED",
      createdByUserId: userId,
    },
  });

  await adminClient.inventoryDisposal.create({
    data: {
      id: inventoryDisposalId,
      institutionId,
      assetId: inventoryDisposableAssetId,
      terminalStatus: "DISPOSED",
      method: "SCRAPPED",
      disposedAt: new Date("2027-01-20T00:00:00.000Z"),
      actorUserId: userId,
    },
  });

  // Phase-9.6 Service Requests Management tables (design §8). Seeded via the
  // RLS-bypassing adminClient in child-safe order so the RESTRICT composite FKs
  // are satisfied: type -> field definition + request (status OPEN, dueAt set
  // deterministically) -> activity + feedback. The request stays OPEN so the
  // foreign-parent composite-FK tests have a clean non-terminal parent. The two
  // append-only tables (activities, feedback) only block UPDATE/DELETE, so
  // adminClient can INSERT them here and delete them in teardown within a scoped
  // trigger-disable.
  await adminClient.serviceRequestType.create({
    data: {
      id: serviceRequestTypeId,
      institutionId,
      name: `${PREFIX}Request Type ${key}`,
      code: id(`SRCODE_${key}`),
      category: "facilities",
      slaTargetHours: 24,
      requiresApproval: false,
      isActive: true,
      createdByUserId: userId,
    },
  });

  await adminClient.serviceRequestFieldDefinition.create({
    data: {
      id: serviceRequestFieldId,
      institutionId,
      serviceRequestTypeId: serviceRequestTypeId,
      fieldKey: "summary",
      label: `${PREFIX}Summary ${key}`,
      dataType: "TEXT",
      required: true,
      options: [],
      sortOrder: 0,
      createdByUserId: userId,
    },
  });

  await adminClient.serviceRequest.create({
    data: {
      id: serviceRequestId,
      institutionId,
      requestTypeId: serviceRequestTypeId,
      requesterUserId: userId,
      title: `${PREFIX}Request ${key}`,
      priority: "NORMAL",
      fieldValues: { summary: "seeded" },
      status: "OPEN",
      dueAt: new Date("2027-01-25T00:00:00.000Z"),
      raisedAt: new Date("2027-01-24T00:00:00.000Z"),
    },
  });

  await adminClient.serviceRequestActivity.create({
    data: {
      id: serviceRequestActivityId,
      institutionId,
      serviceRequestId: serviceRequestId,
      kind: "STATUS_CHANGE",
      actorUserId: userId,
      toStatus: "OPEN",
    },
  });

  await adminClient.serviceRequestFeedback.create({
    data: {
      id: serviceRequestFeedbackId,
      institutionId,
      serviceRequestId: serviceRequestId,
      requesterUserId: userId,
      rating: 5,
      comment: `${PREFIX}thanks ${key}`,
    },
  });

  // Phase-9.7 Document Management tables (design §16.3). Seeded via the
  // RLS-bypassing adminClient in child-safe order so the RESTRICT composite FKs
  // are satisfied: a retention policy -> a document (ACTIVE, owner = the seeded
  // user, pointing at the version via currentVersionId) -> a version (storageKey
  // is a STRING ONLY — NO blob upload, the tenant-escape suite must touch NO
  // object storage) -> a user-grant on the seeded doc -> an access-log row
  // (DOWNLOAD_URL_MINTED, versionId = the seeded version id string). The two
  // append-only ledgers (versions, access_logs) forbid UPDATE/DELETE and
  // documents forbids DELETE unconditionally, so teardown deletes them within a
  // scoped trigger-disable (the inventory/service-requests dance).
  await adminClient.documentRetentionPolicy.create({
    data: {
      id: documentRetentionPolicyId,
      institutionId,
      name: `${PREFIX}Retention ${key}`,
      retentionDays: 365,
      createdByUserId: userId,
    },
  });

  await adminClient.document.create({
    data: {
      id: documentId,
      institutionId,
      title: `${PREFIX}Document ${key}`,
      ownerUserId: userId,
      status: "ACTIVE",
      currentVersionId: documentVersionId, // plain pointer (NO FK)
      retentionPolicyId: documentRetentionPolicyId,
      createdByUserId: userId,
    },
  });

  await adminClient.documentVersion.create({
    data: {
      id: documentVersionId,
      institutionId,
      documentId: documentId,
      version: 1,
      filename: `${PREFIX}file-${key}.txt`,
      contentType: "text/plain",
      sizeBytes: 11n,
      checksumSha256: "a".repeat(64), // 64-hex (CHECK); NO real blob
      storageKey: `${institutionId}/${documentId}/${documentVersionId}`,
      uploadedByUserId: userId,
    },
  });

  await adminClient.documentAccessGrant.create({
    data: {
      id: documentAccessGrantId,
      institutionId,
      documentId: documentId,
      granteeUserId: userId,
      accessLevel: "READ",
      grantedByUserId: userId,
    },
  });

  await adminClient.documentAccessLog.create({
    data: {
      id: documentAccessLogId,
      institutionId,
      documentId: documentId,
      versionId: documentVersionId, // NOT NULL recorded id (string)
      userId: userId,
      action: "DOWNLOAD_URL_MINTED",
    },
  });
  // Notice board: a PUBLISHED notice, one recipient row and one attachment row
  // (storageKey is a STRING ONLY, no blob upload).
  await adminClient.notice.create({
    data: {
      id: noticeId,
      institutionId,
      title: `${PREFIX}Notice ${key}`,
      body: "Notice body",
      priority: "NORMAL",
      status: "PUBLISHED",
      audience: { clauses: [{ type: "INSTITUTION" }] },
      posterScope: "INSTITUTION",
      postedByUserId: userId,
      posterRoleKey: "ADMIN",
      snapshotAt: new Date(),
      publishedAt: new Date(),
      recipientCount: 1,
    },
  });
  await adminClient.noticeRecipient.create({
    data: { id: noticeRecipientId, institutionId, noticeId, userId },
  });
  await adminClient.noticeAttachment.create({
    data: {
      id: noticeAttachmentId,
      institutionId,
      noticeId,
      filename: `${PREFIX}file-${key}.pdf`,
      contentType: "application/pdf",
      sizeBytes: 11,
      checksumSha256: "b".repeat(64),
      storageKey: `notices/${institutionId}/${noticeId}/${noticeAttachmentId}`,
      uploadedByUserId: userId,
    },
  });
  // Guardians: a GUARDIAN user + profile, one ACTIVE link to the seeded student,
  // the tenant settings row and one overdue-alert claim row for the seeded pass.
  await adminClient.user.create({
    data: {
      id: guardianUserId,
      email: `${PREFIX.toLowerCase()}guardian_${key.toLowerCase()}@example.test`,
      role: "GUARDIAN",
      institutionId,
    },
  });
  await adminClient.guardianProfile.create({
    data: { id: guardianProfileId, institutionId, userId: guardianUserId, name: `${PREFIX}Guardian ${key}` },
  });
  await adminClient.guardianLink.create({
    data: {
      id: guardianLinkId,
      institutionId,
      guardianUserId,
      studentId: studentProfileId,
      relationship: "MOTHER",
      createdByUserId: userId,
    },
  });
  await adminClient.guardianSettings.create({
    data: { id: guardianSettingsId, institutionId, shareAdultMovements: false, updatedByUserId: userId },
  });
  await adminClient.guardianOverdueAlert.create({
    data: { id: guardianOverdueAlertId, institutionId, passId: gatePassId },
  });
  return {
    institutionId,
    departmentId,
    userId,
    studentProfileId,
    reasonId,
    gateId,
    gatePassId,
    membershipId,
    membershipRoleId,
    institutionModuleId,
    academicSessionId,
    academicTermId,
    programId,
    calendarDayId,
    studentDocumentId,
    courseId,
    subjectId,
    classSectionId,
    classEnrollmentId,
    facultyUserId,
    facultyProfileId,
    facultyAssignmentId,
    timetableId,
    scheduledClassId,
    attendanceSessionId,
    attendanceRecordId,
    attendanceCorrectionId,
    bookTitleId,
    bookCopyId,
    bookCopyReservedId,
    libraryLoanId,
    bookReservationId,
    libraryFineId,
    admissionCampaignId,
    admissionCampaignProgramId,
    applicationId,
    applicationDocumentId,
    admissionOfferId,
    enrollmentId,
    feeStructureId,
    feeComponentId,
    studentChargeId,
    paymentTransactionId,
    concessionDefinitionId,
    refundId,
    examinationId,
    gradingSchemeId: examGradingSchemeId,
    gradeBandId,
    examScheduleId,
    assessmentId,
    candidateId,
    marksRecordId,
    resultPublicationId,
    reevalRequestId,
    facultyQualificationId,
    facultyWorkloadPolicyId,
    facultyWorkloadId,
    hrUserId,
    hrEmployeeId,
    hrContractId,
    hrLeavePolicyId,
    hrLeaveApplicationId,
    hrShiftId,
    hrEmployeeAttendanceId,
    hostelBuildingId,
    hostelRoomId,
    hostelAllocationId,
    hostelLeaveId,
    hostelMaintenanceId,
    transportVehicleId,
    transportDriverId,
    transportRouteId,
    transportStopId,
    transportAssignmentId,
    transportEnrollmentId,
    transportMaintenanceId,
    transportScheduleId,
    inventoryCategoryId,
    inventoryAssetId,
    inventoryStockItemId,
    inventoryMaintenanceId,
    inventoryAuditSessionId,
    inventoryCustodyTransferId,
    inventoryStockMovementId,
    inventoryAuditLineId,
    inventoryDisposableAssetId,
    inventoryDisposalId,
    serviceRequestTypeId,
    serviceRequestFieldId,
    serviceRequestId,
    serviceRequestActivityId,
    serviceRequestFeedbackId,
    documentRetentionPolicyId,
    documentId,
    documentVersionId,
    documentAccessGrantId,
    documentAccessLogId,
    noticeId,
    noticeRecipientId,
    noticeAttachmentId,
    guardianUserId,
    guardianProfileId,
    guardianLinkId,
    guardianSettingsId,
    guardianOverdueAlertId,
  };
}

export async function seedBothTenants(): Promise<void> {
  // Clean any residue from a previous aborted run first (idempotent).
  await cleanup();
  seeded.A = await withRetry(() => seedTenant("A"));
  seeded.B = await withRetry(() => seedTenant("B"));
}

/** Delete exactly the ESCAPE_TEST_ rows, child-first to respect FKs. */
export async function cleanup(): Promise<void> {
  const where = { institutionId: { startsWith: PREFIX } };
  // Guardian tables FIRST (they reference users / student_profiles / gate_passes
  // with ON DELETE RESTRICT). links / settings / overdue_alerts guard triggers
  // forbid DELETE, so delete with them disabled for the duration of the delete.
  const guardianGuardedTables = [
    { table: "guardian_overdue_alerts", trigger: "guardian_overdue_alerts_guard" },
    { table: "guardian_links", trigger: "guardian_links_guard" },
    { table: "guardian_settings", trigger: "guardian_settings_guard" },
  ];
  for (const { table, trigger } of guardianGuardedTables) {
    await withRetry(() =>
      adminClient.$executeRawUnsafe(`ALTER TABLE "${table}" DISABLE TRIGGER "${trigger}"`),
    );
  }
  try {
    await withRetry(() => adminClient.guardianOverdueAlert.deleteMany({ where }));
    await withRetry(() => adminClient.guardianLink.deleteMany({ where }));
    await withRetry(() => adminClient.guardianSettings.deleteMany({ where }));
    await withRetry(() => adminClient.guardianProfile.deleteMany({ where }));
  } finally {
    for (const { table, trigger } of guardianGuardedTables) {
      await withRetry(() =>
        adminClient.$executeRawUnsafe(`ALTER TABLE "${table}" ENABLE TRIGGER "${trigger}"`),
      );
    }
  }
  // Notice board tables (child -> parent). All three guard triggers forbid
  // DELETE, so delete with them disabled for the duration of the delete.
  const noticeGuardedTables = [
    { table: "notice_recipients", trigger: "notice_recipients_guard" },
    { table: "notice_attachments", trigger: "notice_attachments_guard" },
    { table: "notices", trigger: "notices_guard" },
  ];
  for (const { table, trigger } of noticeGuardedTables) {
    await withRetry(() =>
      adminClient.$executeRawUnsafe(`ALTER TABLE "${table}" DISABLE TRIGGER "${trigger}"`),
    );
  }
  try {
    await withRetry(() => adminClient.noticeRecipient.deleteMany({ where }));
    await withRetry(() => adminClient.noticeAttachment.deleteMany({ where }));
    await withRetry(() => adminClient.notice.deleteMany({ where }));
  } finally {
    for (const { table, trigger } of noticeGuardedTables) {
      await withRetry(() =>
        adminClient.$executeRawUnsafe(`ALTER TABLE "${table}" ENABLE TRIGGER "${trigger}"`),
      );
    }
  }
  // Phase-9.7 Document Management tables FIRST (child -> parent), BEFORE the
  // users / departments / institution deletes below (the composite FKs to
  // users/departments and the children's FKs to the document/policy are ON
  // DELETE RESTRICT). The two append-only ledgers (versions, access_logs) forbid
  // UPDATE/DELETE and documents forbids DELETE unconditionally, so delete them
  // with those triggers disabled (the inventory dance). Order: access_logs +
  // versions + grants (children of document) -> documents -> retention_policies.
  const documentGuardedTables = [
    { table: "document_versions", trigger: "document_versions_no_update_delete" },
    { table: "document_access_logs", trigger: "document_access_logs_no_update_delete" },
    { table: "documents", trigger: "document_status_guard" },
  ];
  for (const { table, trigger } of documentGuardedTables) {
    await withRetry(() =>
      adminClient.$executeRawUnsafe(`ALTER TABLE "${table}" DISABLE TRIGGER "${trigger}"`),
    );
  }
  try {
    await withRetry(() => adminClient.documentAccessLog.deleteMany({ where }));
    await withRetry(() => adminClient.documentVersion.deleteMany({ where }));
    await withRetry(() => adminClient.documentAccessGrant.deleteMany({ where }));
    await withRetry(() => adminClient.document.deleteMany({ where }));
  } finally {
    for (const { table, trigger } of documentGuardedTables) {
      await withRetry(() =>
        adminClient.$executeRawUnsafe(`ALTER TABLE "${table}" ENABLE TRIGGER "${trigger}"`),
      );
    }
  }
  await withRetry(() => adminClient.documentRetentionPolicy.deleteMany({ where }));
  // Phase-9.6 Service Requests Management tables FIRST (child -> parent), BEFORE
  // the users / departments / institution deletes below (the composite FKs to
  // users/departments and the children's FKs to the request/type are ON DELETE
  // RESTRICT). The two append-only tables (activities, feedback) forbid
  // UPDATE/DELETE and service_requests forbids DELETE unconditionally, so delete
  // them with those triggers disabled (the inventory dance). Order: activities +
  // feedback (children of request) -> requests -> field_definitions -> types.
  const serviceRequestGuardedTables = [
    { table: "service_request_activities", trigger: "service_request_activities_no_update_delete" },
    { table: "service_request_feedback", trigger: "service_request_feedback_no_update_delete" },
    { table: "service_requests", trigger: "service_request_status_guard" },
  ];
  for (const { table, trigger } of serviceRequestGuardedTables) {
    await withRetry(() =>
      adminClient.$executeRawUnsafe(`ALTER TABLE "${table}" DISABLE TRIGGER "${trigger}"`),
    );
  }
  try {
    await withRetry(() => adminClient.serviceRequestActivity.deleteMany({ where }));
    await withRetry(() => adminClient.serviceRequestFeedback.deleteMany({ where }));
    await withRetry(() => adminClient.serviceRequest.deleteMany({ where }));
  } finally {
    for (const { table, trigger } of serviceRequestGuardedTables) {
      await withRetry(() =>
        adminClient.$executeRawUnsafe(`ALTER TABLE "${table}" ENABLE TRIGGER "${trigger}"`),
      );
    }
  }
  await withRetry(() => adminClient.serviceRequestFieldDefinition.deleteMany({ where }));
  await withRetry(() => adminClient.serviceRequestType.deleteMany({ where }));
  // Phase-9.5 Inventory & Assets Management tables FIRST (child -> parent),
  // BEFORE the transport / users / departments / institution deletes below (the
  // assets' composite FKs to users/departments and the children's FKs to assets
  // are ON DELETE RESTRICT). The four append-only tables (custody_transfers,
  // stock_movements, audit_lines, disposals) forbid UPDATE/DELETE and the three
  // column-guard tables (assets, maintenance_requests, audit_sessions) forbid
  // DELETE unconditionally, so delete them all with those triggers disabled (the
  // examinations/marks_records dance). Order: audit_lines + stock_movements +
  // custody_transfers + disposals + maintenance_requests (children) ->
  // stock_items -> audit_sessions -> assets -> categories.
  const inventoryGuardedTables = [
    { table: "inventory_custody_transfers", trigger: "inventory_custody_transfers_no_update_delete" },
    { table: "inventory_stock_movements", trigger: "inventory_stock_movements_no_update_delete" },
    { table: "inventory_audit_lines", trigger: "inventory_audit_lines_no_update_delete" },
    { table: "inventory_disposals", trigger: "inventory_disposals_no_update_delete" },
    { table: "inventory_maintenance_requests", trigger: "inventory_maintenance_requests_guard" },
    { table: "inventory_assets", trigger: "inventory_assets_guard" },
    { table: "inventory_audit_sessions", trigger: "inventory_audit_sessions_guard" },
  ];
  for (const { table, trigger } of inventoryGuardedTables) {
    await withRetry(() =>
      adminClient.$executeRawUnsafe(`ALTER TABLE "${table}" DISABLE TRIGGER "${trigger}"`),
    );
  }
  try {
    await withRetry(() => adminClient.inventoryAuditLine.deleteMany({ where }));
    await withRetry(() => adminClient.inventoryStockMovement.deleteMany({ where }));
    await withRetry(() => adminClient.inventoryCustodyTransfer.deleteMany({ where }));
    await withRetry(() => adminClient.inventoryDisposal.deleteMany({ where }));
    await withRetry(() => adminClient.inventoryMaintenanceRequest.deleteMany({ where }));
    await withRetry(() => adminClient.inventoryStockItem.deleteMany({ where }));
    await withRetry(() => adminClient.inventoryAuditSession.deleteMany({ where }));
    await withRetry(() => adminClient.inventoryAsset.deleteMany({ where }));
  } finally {
    for (const { table, trigger } of inventoryGuardedTables) {
      await withRetry(() =>
        adminClient.$executeRawUnsafe(`ALTER TABLE "${table}" ENABLE TRIGGER "${trigger}"`),
      );
    }
  }
  await withRetry(() => adminClient.inventoryAssetCategory.deleteMany({ where }));
  // Phase-9.4 Transport Management tables FIRST (child -> parent), BEFORE the
  // student_profiles / users / institution deletes below (the enrollment's
  // composite FKs to student_profiles/routes/stops and the tenant-root FKs are ON
  // DELETE RESTRICT). There is NO append-only transport table this phase, so
  // every one of the eight is deleted here — none is excluded. The three
  // column-guard tables (transport_route_assignments, transport_enrollments,
  // transport_vehicle_maintenance_requests) forbid DELETE unconditionally, so
  // delete them with those triggers disabled (the examinations/marks_records
  // dance). Order: schedules + maintenance + enrollments + assignments (children)
  // -> stops -> routes + drivers + vehicles.
  await withRetry(() => adminClient.transportRouteSchedule.deleteMany({ where }));
  const transportGuardedTables = [
    {
      table: "transport_vehicle_maintenance_requests",
      trigger: "transport_vehicle_maintenance_requests_guard",
    },
    { table: "transport_enrollments", trigger: "transport_enrollments_guard" },
    { table: "transport_route_assignments", trigger: "transport_route_assignments_guard" },
  ];
  for (const { table, trigger } of transportGuardedTables) {
    await withRetry(() =>
      adminClient.$executeRawUnsafe(`ALTER TABLE "${table}" DISABLE TRIGGER "${trigger}"`),
    );
  }
  try {
    await withRetry(() => adminClient.transportVehicleMaintenanceRequest.deleteMany({ where }));
    await withRetry(() => adminClient.transportEnrollment.deleteMany({ where }));
    await withRetry(() => adminClient.transportRouteAssignment.deleteMany({ where }));
  } finally {
    for (const { table, trigger } of transportGuardedTables) {
      await withRetry(() =>
        adminClient.$executeRawUnsafe(`ALTER TABLE "${table}" ENABLE TRIGGER "${trigger}"`),
      );
    }
  }
  await withRetry(() => adminClient.transportRouteStop.deleteMany({ where }));
  await withRetry(() => adminClient.transportRoute.deleteMany({ where }));
  await withRetry(() => adminClient.transportDriver.deleteMany({ where }));
  await withRetry(() => adminClient.transportVehicle.deleteMany({ where }));
  // Phase-9.2 HR Management tables FIRST (child -> parent), BEFORE the
  // users / departments / institution deletes below (hr_employees references
  // users + departments with ON DELETE RESTRICT). The append-only
  // hr_employee_attendance_history is never seeded by the generic loop, so there
  // is nothing to delete here for it (the faculty_teaching_history /
  // marks_record_history precedent) — but a self-contained append-only case
  // seeds + self-cleans a ledger row; if it errored mid-way it can leave residue,
  // so delete defensively here within a scoped trigger-disable (no-op when
  // empty). Then: attendance -> (leave-application + contract, guard-disabled) ->
  // leave-policy -> shift -> employee -> hr user. hr_contracts +
  // hr_leave_applications carry column-guard triggers that forbid DELETE
  // unconditionally, so delete them with those triggers disabled (the
  // examinations / marks_records dance).
  await withRetry(() =>
    adminClient.$executeRawUnsafe(
      `ALTER TABLE "hr_employee_attendance_history" DISABLE TRIGGER "hr_employee_attendance_history_no_update_delete"`,
    ),
  );
  try {
    await withRetry(() => adminClient.hrEmployeeAttendanceHistory.deleteMany({ where }));
  } finally {
    await withRetry(() =>
      adminClient.$executeRawUnsafe(
        `ALTER TABLE "hr_employee_attendance_history" ENABLE TRIGGER "hr_employee_attendance_history_no_update_delete"`,
      ),
    );
  }
  await withRetry(() => adminClient.hrEmployeeAttendance.deleteMany({ where }));
  const hrGuardedTables = [
    { table: "hr_leave_applications", trigger: "hr_leave_applications_guard" },
    { table: "hr_contracts", trigger: "hr_contracts_guard" },
  ];
  for (const { table, trigger } of hrGuardedTables) {
    await withRetry(() =>
      adminClient.$executeRawUnsafe(`ALTER TABLE "${table}" DISABLE TRIGGER "${trigger}"`),
    );
  }
  try {
    await withRetry(() => adminClient.hrLeaveApplication.deleteMany({ where }));
    await withRetry(() => adminClient.hrContract.deleteMany({ where }));
  } finally {
    for (const { table, trigger } of hrGuardedTables) {
      await withRetry(() =>
        adminClient.$executeRawUnsafe(`ALTER TABLE "${table}" ENABLE TRIGGER "${trigger}"`),
      );
    }
  }
  await withRetry(() => adminClient.hrLeavePolicy.deleteMany({ where }));
  await withRetry(() => adminClient.hrShift.deleteMany({ where }));
  await withRetry(() => adminClient.hrEmployee.deleteMany({ where }));

  // Phase-9.3 Hostel Management tables FIRST (child -> parent), BEFORE the
  // hostel_rooms / hostel_buildings / student_profiles deletes below (their
  // composite FKs are ON DELETE RESTRICT). The append-only hostel_check_events
  // is never seeded by the generic loop, so there is nothing to delete here for
  // it; but a self-contained append-only case seeds + self-cleans a row, so
  // delete defensively here within its own trigger-disable (no-op when empty) in
  // case that case errored mid-way. The three column-guard tables
  // (hostel_room_allocations, hostel_leave_applications,
  // hostel_maintenance_requests) forbid DELETE unconditionally, so delete them
  // with those triggers disabled (the examinations/marks_records dance). Order:
  // check_events -> maintenance -> leave -> allocations -> rooms -> buildings.
  await withRetry(() =>
    adminClient.$executeRawUnsafe(
      `ALTER TABLE "hostel_check_events" DISABLE TRIGGER "hostel_check_events_no_update_delete"`,
    ),
  );
  try {
    await withRetry(() => adminClient.hostelCheckEvent.deleteMany({ where }));
  } finally {
    await withRetry(() =>
      adminClient.$executeRawUnsafe(
        `ALTER TABLE "hostel_check_events" ENABLE TRIGGER "hostel_check_events_no_update_delete"`,
      ),
    );
  }
  const hostelGuardedTables = [
    { table: "hostel_maintenance_requests", trigger: "hostel_maintenance_requests_guard" },
    { table: "hostel_leave_applications", trigger: "hostel_leave_applications_guard" },
    { table: "hostel_room_allocations", trigger: "hostel_room_allocations_guard" },
  ];
  for (const { table, trigger } of hostelGuardedTables) {
    await withRetry(() =>
      adminClient.$executeRawUnsafe(`ALTER TABLE "${table}" DISABLE TRIGGER "${trigger}"`),
    );
  }
  try {
    await withRetry(() => adminClient.hostelMaintenanceRequest.deleteMany({ where }));
    await withRetry(() => adminClient.hostelLeaveApplication.deleteMany({ where }));
    await withRetry(() => adminClient.hostelRoomAllocation.deleteMany({ where }));
  } finally {
    for (const { table, trigger } of hostelGuardedTables) {
      await withRetry(() =>
        adminClient.$executeRawUnsafe(`ALTER TABLE "${table}" ENABLE TRIGGER "${trigger}"`),
      );
    }
  }
  await withRetry(() => adminClient.hostelRoom.deleteMany({ where }));
  await withRetry(() => adminClient.hostelBuilding.deleteMany({ where }));
  // Phase-9.1 Faculty Management tables FIRST (leaves), BEFORE the
  // faculty_profiles / academic_terms deletes below (their composite FKs are ON
  // DELETE RESTRICT). The three mutable tables are deleted directly; the
  // append-only faculty_teaching_history carries a BEFORE UPDATE OR DELETE
  // trigger that blocks even adminClient, so it is deleted within a scoped
  // trigger-disable (the marks_record_history / student_profile_history dance).
  // A self-contained append-only case seeds + self-cleans history rows; if it
  // errored mid-way it can leave residue, so delete defensively here (no-op when
  // empty).
  await withRetry(() =>
    adminClient.$executeRawUnsafe(
      `ALTER TABLE "faculty_teaching_history" DISABLE TRIGGER "faculty_teaching_history_no_update_delete"`,
    ),
  );
  try {
    await withRetry(() => adminClient.facultyTeachingHistory.deleteMany({ where }));
  } finally {
    await withRetry(() =>
      adminClient.$executeRawUnsafe(
        `ALTER TABLE "faculty_teaching_history" ENABLE TRIGGER "faculty_teaching_history_no_update_delete"`,
      ),
    );
  }
  await withRetry(() => adminClient.facultyWorkload.deleteMany({ where }));
  await withRetry(() => adminClient.facultyWorkloadPolicy.deleteMany({ where }));
  await withRetry(() => adminClient.facultyQualification.deleteMany({ where }));
  // Phase-8 exams tables FIRST (child -> parent), BEFORE the student_profiles /
  // subjects / programs / academic_sessions / terms deletes below (their
  // composite FKs are ON DELETE RESTRICT). The three INSERT-only tables
  // (marks_record_history, result_publications, result_snapshots) are never
  // seeded by the generic loop, so there is nothing to delete here for them (the
  // payment_allocations / application_reviews precedent). marks_records +
  // examinations carry column-guard triggers that forbid DELETE unconditionally,
  // so delete them with those triggers disabled (the audit_events dance). Order:
  // marks_records -> candidates -> assessments -> exam_schedules -> grade_bands
  // -> grading_schemes -> examinations.
  // Slice 8.2: reeval_requests + result_publications carry column-guard triggers
  // that forbid DELETE unconditionally, so delete them (child-first) within the
  // same scoped trigger-disable dance. Order: reeval_requests ->
  // (marks_records/candidates/... below) and result_publications BEFORE
  // examinations/grading_schemes. The two INSERT-only snapshot/history tables are
  // never seeded here, so nothing to delete for them.
  // The three INSERT-only exam tables are never seeded by the generic loop, but a
  // self-contained append-only case (3p7) seeds + normally self-cleans rows under
  // the prefix; if that case errored mid-way it can leave residue that blocks the
  // marks_records / result_publications deletes below. Defensively delete them
  // here within their own trigger-disable (no-op when empty).
  const examInsertOnlyTables = [
    { table: "result_snapshots", trigger: "result_snapshots_no_update_delete" },
    { table: "marks_record_history", trigger: "marks_record_history_no_update_delete" },
  ];
  for (const { table, trigger } of examInsertOnlyTables) {
    await withRetry(() =>
      adminClient.$executeRawUnsafe(`ALTER TABLE "${table}" DISABLE TRIGGER "${trigger}"`),
    );
  }
  try {
    await withRetry(() => adminClient.resultSnapshot.deleteMany({ where }));
    await withRetry(() => adminClient.marksRecordHistory.deleteMany({ where }));
  } finally {
    for (const { table, trigger } of examInsertOnlyTables) {
      await withRetry(() =>
        adminClient.$executeRawUnsafe(`ALTER TABLE "${table}" ENABLE TRIGGER "${trigger}"`),
      );
    }
  }
  const examGuardedTables = [
    { table: "marks_records", trigger: "marks_records_guard" },
    { table: "examinations", trigger: "examinations_guard" },
    { table: "reeval_requests", trigger: "reeval_requests_guard" },
    { table: "result_publications", trigger: "result_publications_guard" },
  ];
  for (const { table, trigger } of examGuardedTables) {
    await withRetry(() =>
      adminClient.$executeRawUnsafe(`ALTER TABLE "${table}" DISABLE TRIGGER "${trigger}"`),
    );
  }
  try {
    await withRetry(() => adminClient.reevalRequest.deleteMany({ where }));
    await withRetry(() => adminClient.marksRecord.deleteMany({ where }));
    await withRetry(() => adminClient.candidate.deleteMany({ where }));
    await withRetry(() => adminClient.assessment.deleteMany({ where }));
    await withRetry(() => adminClient.examSchedule.deleteMany({ where }));
    await withRetry(() => adminClient.resultPublication.deleteMany({ where }));
    await withRetry(() => adminClient.gradeBand.deleteMany({ where }));
    await withRetry(() => adminClient.gradingScheme.deleteMany({ where }));
    await withRetry(() => adminClient.examination.deleteMany({ where }));
  } finally {
    for (const { table, trigger } of examGuardedTables) {
      await withRetry(() =>
        adminClient.$executeRawUnsafe(`ALTER TABLE "${table}" ENABLE TRIGGER "${trigger}"`),
      );
    }
  }
  // Phase-7 fees slice 7.1 tables FIRST (child -> parent), BEFORE the slice-1
  // fees teardown below (refund_reversals/concession_credits -> refunds/
  // student_concessions reference student_charges/payment_transactions with ON
  // DELETE RESTRICT). The four INSERT-only tables + refunds carry triggers that
  // forbid UPDATE/DELETE, so delete them with those triggers disabled (the
  // audit_events dance). Order: refund_reversals -> refunds -> concession_credits
  // -> student_concessions -> concession_definitions -> adjustments.
  const slice2GuardedTables = [
    { table: "refund_reversals", trigger: "refund_reversals_no_update_delete" },
    { table: "refunds", trigger: "refunds_guard" },
    { table: "concession_credits", trigger: "concession_credits_no_update_delete" },
    { table: "student_concessions", trigger: "student_concessions_no_update_delete" },
    { table: "adjustments", trigger: "adjustments_no_update_delete" },
  ];
  for (const { table, trigger } of slice2GuardedTables) {
    await withRetry(() =>
      adminClient.$executeRawUnsafe(`ALTER TABLE "${table}" DISABLE TRIGGER "${trigger}"`),
    );
  }
  try {
    await withRetry(() => adminClient.refundReversal.deleteMany({ where }));
    await withRetry(() => adminClient.refund.deleteMany({ where }));
    await withRetry(() => adminClient.concessionCredit.deleteMany({ where }));
    await withRetry(() => adminClient.studentConcession.deleteMany({ where }));
    await withRetry(() => adminClient.adjustment.deleteMany({ where }));
  } finally {
    for (const { table, trigger } of slice2GuardedTables) {
      await withRetry(() =>
        adminClient.$executeRawUnsafe(`ALTER TABLE "${table}" ENABLE TRIGGER "${trigger}"`),
      );
    }
  }
  await withRetry(() => adminClient.concessionDefinition.deleteMany({ where }));

  // FEAT-004 Phase-7 fees (slice 1) tables NEXT (child -> parent), BEFORE the
  // student_profiles / programs / academic_sessions deletes below (their
  // composite FKs are ON DELETE RESTRICT). The three fully append-only tables
  // (payment_allocations, receipts, processed_webhook_events) are never seeded by
  // the escape setup, so there is nothing to delete here for them (their
  // self-contained cases manage their own rows within a scoped trigger-disable).
  // payment_transactions + student_charges carry column-guard triggers that
  // forbid DELETE unconditionally, so delete them with those triggers disabled
  // (the audit_events / student_profile_history dance). Order: payment_transactions
  // -> student_charges -> fee_components -> fee_structures.
  await withRetry(() =>
    adminClient.$executeRawUnsafe(
      `ALTER TABLE "payment_transactions" DISABLE TRIGGER "payment_transactions_guard"`,
    ),
  );
  await withRetry(() =>
    adminClient.$executeRawUnsafe(
      `ALTER TABLE "student_charges" DISABLE TRIGGER "student_charges_guard"`,
    ),
  );
  try {
    await withRetry(() => adminClient.paymentTransaction.deleteMany({ where }));
    await withRetry(() => adminClient.studentCharge.deleteMany({ where }));
  } finally {
    await withRetry(() =>
      adminClient.$executeRawUnsafe(
        `ALTER TABLE "payment_transactions" ENABLE TRIGGER "payment_transactions_guard"`,
      ),
    );
    await withRetry(() =>
      adminClient.$executeRawUnsafe(
        `ALTER TABLE "student_charges" ENABLE TRIGGER "student_charges_guard"`,
      ),
    );
  }
  await withRetry(() => adminClient.feeComponent.deleteMany({ where }));
  await withRetry(() => adminClient.feeStructure.deleteMany({ where }));
  // Phase-6 admissions tables FIRST (child -> parent): enrollments + offers +
  // documents + campaign_programs (leaves) -> applications -> campaigns, all
  // BEFORE the student_profiles / programs / academic_sessions deletes below
  // (their composite FKs are ON DELETE RESTRICT). The append-only
  // application_reviews is never seeded by the generic loop, so there is nothing
  // to delete here for it (the schedule_revisions / audit_events precedent).
  await withRetry(() => adminClient.enrollment.deleteMany({ where }));
  await withRetry(() => adminClient.admissionOffer.deleteMany({ where }));
  await withRetry(() => adminClient.applicationDocument.deleteMany({ where }));
  await withRetry(() => adminClient.admissionCampaignProgram.deleteMany({ where }));
  await withRetry(() => adminClient.application.deleteMany({ where }));
  await withRetry(() => adminClient.admissionCampaign.deleteMany({ where }));
  // Phase-4 attendance tables FIRST (child -> parent): corrections -> records ->
  // sessions, BEFORE the scheduled_classes / class_enrollments / student_profiles
  // deletes below (their composite FKs are ON DELETE RESTRICT). The append-only
  // attendance_record_history is never seeded by the generic loop, so there is
  // nothing to delete here for it (schedule_revisions precedent).
  await withRetry(() => adminClient.attendanceCorrection.deleteMany({ where }));
  await withRetry(() => adminClient.attendanceRecord.deleteMany({ where }));
  await withRetry(() => adminClient.attendanceSession.deleteMany({ where }));
  // Phase-5 library tables FIRST (child -> parent): fines + reservations + loans
  // (which reference student_profiles + book_copies with ON DELETE RESTRICT) ->
  // book_copies -> book_titles, all BEFORE the student_profiles / institution
  // deletes below. No append-only library table this phase.
  await withRetry(() => adminClient.libraryFine.deleteMany({ where }));
  await withRetry(() => adminClient.bookReservation.deleteMany({ where }));
  await withRetry(() => adminClient.libraryLoan.deleteMany({ where }));
  await withRetry(() => adminClient.bookCopy.deleteMany({ where }));
  await withRetry(() => adminClient.bookTitle.deleteMany({ where }));
  // FEAT-004 Phase-3 classes tables next, child -> parent per the §6.10 RESTRICT
  // FKs, so they do not block the student_profiles / programs / sessions / terms /
  // departments / users deletes below. Order: enrollments + scheduled_classes +
  // faculty_assignments (leaves) -> timetables + subjects + sections (mid) ->
  // courses + faculty_profiles (parents of the above but children of
  // programs/terms/departments/users). schedule_revisions is append-only and
  // never seeded by the generic loop, so there is nothing to delete here for it.
  await withRetry(() => adminClient.classEnrollment.deleteMany({ where }));
  await withRetry(() => adminClient.scheduledClass.deleteMany({ where }));
  await withRetry(() => adminClient.facultyAssignment.deleteMany({ where }));
  await withRetry(() => adminClient.timetable.deleteMany({ where }));
  await withRetry(() => adminClient.subject.deleteMany({ where }));
  await withRetry(() => adminClient.classSection.deleteMany({ where }));
  await withRetry(() => adminClient.course.deleteMany({ where }));
  await withRetry(() => adminClient.facultyProfile.deleteMany({ where }));
  // B-2 tenant-owned RBAC tables first (child -> parent), so the new RESTRICT
  // composite FKs (membership_roles -> institution_memberships -> users) do not
  // block the user/department/institution deletes below.
  // NOTE: the escape suite itself seeds no audit_events / support_grants rows
  // (the FEAT-003 superadmin-security integration suite is self-contained under
  // its own prefix and cleans up its own rows). Nothing to delete here for the
  // two new tables.
  await withRetry(() => adminClient.membershipRole.deleteMany({ where }));
  await withRetry(() => adminClient.institutionMembership.deleteMany({ where }));
  // institution_modules: child-first (before the institution delete) because the
  // tenant-root FK is ON DELETE RESTRICT.
  await withRetry(() => adminClient.institutionModule.deleteMany({ where }));
  // FEAT-003: the generalized student_profiles row carries composite same-tenant
  // FKs to programs/academic_sessions/academic_terms with ON DELETE SET NULL.
  // A SET NULL on a COMPOSITE FK nulls BOTH columns, including the NOT NULL
  // institutionId — so deleting those academic parents while a student still
  // links to them raises a null-constraint violation. The student_profiles row
  // (and its student_documents child — composite FK ON DELETE RESTRICT) must
  // therefore be removed BEFORE the programs/sessions/terms it links to. Gate
  // passes + their events reference student_profiles (RESTRICT), so those come
  // out first, then documents, then the student rows.
  await withRetry(() => adminClient.gateEvent.deleteMany({ where }));
  await withRetry(() => adminClient.emergencyOverride.deleteMany({ where }));
  await withRetry(() => adminClient.gatePass.deleteMany({ where }));
  await withRetry(() => adminClient.reliabilityScoreSnapshot.deleteMany({ where }));
  await withRetry(() => adminClient.notification.deleteMany({ where }));
  await withRetry(() => adminClient.auditLog.deleteMany({ where }));
  await withRetry(() => adminClient.guardGateAssignment.deleteMany({ where }));
  await withRetry(() => adminClient.gate.deleteMany({ where }));
  await withRetry(() => adminClient.exitReason.deleteMany({ where }));
  // student_documents (composite FK -> student_profiles ON DELETE RESTRICT) then
  // the student rows themselves — BEFORE the academic parents below.
  // student_profile_history is intentionally NOT deleted here — the append-only
  // BEFORE UPDATE OR DELETE trigger blocks even adminClient; the escape suite
  // seeds no history row (the audit_events / revision precedent).
  await withRetry(() => adminClient.studentDocument.deleteMany({ where }));
  await withRetry(() => adminClient.studentProfile.deleteMany({ where }));
  // FEAT-003 academics MUTABLE tables, now safe to delete (no student links left):
  // calendar days (dept-scoped -> departments RESTRICT) + terms (-> sessions
  // RESTRICT) before the sessions, programs (-> departments RESTRICT) before the
  // departments, and all before the institution. The append-only
  // academic_calendar_day_revisions table is intentionally NOT deleted here.
  await withRetry(() => adminClient.academicCalendarDay.deleteMany({ where }));
  await withRetry(() => adminClient.academicTerm.deleteMany({ where }));
  await withRetry(() => adminClient.academicSession.deleteMany({ where }));
  await withRetry(() => adminClient.program.deleteMany({ where }));
  await withRetry(() => adminClient.hodProfile.deleteMany({ where }));
  await withRetry(() => adminClient.guardProfile.deleteMany({ where }));
  await withRetry(() => adminClient.user.deleteMany({ where }));
  await withRetry(() => adminClient.department.deleteMany({ where }));
  await withRetry(() =>
    adminClient.institution.deleteMany({ where: { id: { startsWith: PREFIX } } }),
  );
}

/**
 * Count remaining test rows across the seeded tables (teardown assertion).
 *
 * Run SEQUENTIALLY (not Promise.all): the postgres session pooler caps at 15
 * clients, and firing every count concurrently alongside teardown connections
 * trips `EMAXCONNSESSION: max clients reached in session mode`. One at a time
 * (with transient-error retry) keeps well under the cap and is plenty fast for a
 * teardown assertion.
 */
export async function countRemainingTestRows(): Promise<number> {
  const where = { institutionId: { startsWith: PREFIX } };
  const counters: Array<() => Promise<number>> = [
    // Phase-9.7 Document Management tables (all six seeded + torn down here).
    // Counted SEQUENTIALLY (session-pooler client cap).
    () => adminClient.guardianOverdueAlert.count({ where }),
    () => adminClient.guardianLink.count({ where }),
    () => adminClient.guardianSettings.count({ where }),
    () => adminClient.guardianProfile.count({ where }),
    () => adminClient.noticeRecipient.count({ where }),
    () => adminClient.noticeAttachment.count({ where }),
    () => adminClient.notice.count({ where }),
    () => adminClient.documentAccessLog.count({ where }),
    () => adminClient.documentVersion.count({ where }),
    () => adminClient.documentAccessGrant.count({ where }),
    () => adminClient.document.count({ where }),
    () => adminClient.documentRetentionPolicy.count({ where }),
    // Phase-9.4 Transport Management MUTABLE tables (NO append-only table this
    // phase, so all eight are seeded + torn down by the generic loop and counted
    // here). Counted SEQUENTIALLY (session-pooler client cap).
    () => adminClient.transportRouteSchedule.count({ where }),
    () => adminClient.transportVehicleMaintenanceRequest.count({ where }),
    () => adminClient.transportEnrollment.count({ where }),
    () => adminClient.transportRouteAssignment.count({ where }),
    () => adminClient.transportRouteStop.count({ where }),
    () => adminClient.transportRoute.count({ where }),
    () => adminClient.transportDriver.count({ where }),
    () => adminClient.transportVehicle.count({ where }),
    // Phase-9.2 HR Management MUTABLE/GUARDED tables (hr_employee_attendance_history
    // is append-only and never seeded by the generic loop, so it is not counted —
    // the faculty_teaching_history precedent). Counted SEQUENTIALLY (pooler cap).
    () => adminClient.hrEmployeeAttendance.count({ where }),
    () => adminClient.hrLeaveApplication.count({ where }),
    () => adminClient.hrContract.count({ where }),
    () => adminClient.hrLeavePolicy.count({ where }),
    () => adminClient.hrShift.count({ where }),
    () => adminClient.hrEmployee.count({ where }),
    // Phase-9.1 faculty-management MUTABLE tables (faculty_teaching_history is
    // append-only and never seeded by the generic loop, so it is not counted —
    // the marks_record_history precedent). Counted SEQUENTIALLY (pooler cap).
    () => adminClient.facultyWorkload.count({ where }),
    () => adminClient.facultyWorkloadPolicy.count({ where }),
    () => adminClient.facultyQualification.count({ where }),
    // Phase-9.3 Hostel Management MUTABLE/GUARDED tables (hostel_check_events is
    // append-only and never seeded by the generic loop, so it is not counted —
    // the faculty_teaching_history precedent). Counted SEQUENTIALLY (pooler cap).
    () => adminClient.hostelMaintenanceRequest.count({ where }),
    () => adminClient.hostelLeaveApplication.count({ where }),
    () => adminClient.hostelRoomAllocation.count({ where }),
    () => adminClient.hostelRoom.count({ where }),
    () => adminClient.hostelBuilding.count({ where }),
    // Phase-8 exams MUTABLE/GUARDED tables (the two INSERT-only snapshot/history
    // tables are never seeded by the generic loop, so they are not counted — the
    // payment_allocations precedent). reeval_requests + the seeded
    // result_publications header ARE seeded in 8.2, so they are counted. Counted
    // SEQUENTIALLY (session-pooler cap).
    () => adminClient.reevalRequest.count({ where }),
    () => adminClient.resultPublication.count({ where }),
    () => adminClient.marksRecord.count({ where }),
    () => adminClient.candidate.count({ where }),
    () => adminClient.assessment.count({ where }),
    () => adminClient.examSchedule.count({ where }),
    () => adminClient.gradeBand.count({ where }),
    () => adminClient.gradingScheme.count({ where }),
    () => adminClient.examination.count({ where }),
    // FEAT-004 Phase-7 fees MUTABLE/GUARDED tables (the three fully append-only
    // tables are never seeded by the generic loop, so they are not counted — the
    // application_reviews precedent). Counted SEQUENTIALLY (session-pooler cap).
    () => adminClient.paymentTransaction.count({ where }),
    () => adminClient.studentCharge.count({ where }),
    () => adminClient.feeComponent.count({ where }),
    () => adminClient.feeStructure.count({ where }),
    // Phase-6 admissions MUTABLE tables (application_reviews is append-only and
    // never seeded by the generic loop, so it is not counted — the
    // schedule_revisions precedent). Counted SEQUENTIALLY (session-pooler cap).
    () => adminClient.enrollment.count({ where }),
    () => adminClient.admissionOffer.count({ where }),
    () => adminClient.applicationDocument.count({ where }),
    () => adminClient.admissionCampaignProgram.count({ where }),
    () => adminClient.application.count({ where }),
    () => adminClient.admissionCampaign.count({ where }),
    // Phase-4 attendance MUTABLE tables (attendance_record_history is append-only
    // and never seeded by the generic loop, so it is not counted — the
    // schedule_revisions precedent). Counted SEQUENTIALLY (session-pooler cap).
    () => adminClient.attendanceCorrection.count({ where }),
    () => adminClient.attendanceRecord.count({ where }),
    () => adminClient.attendanceSession.count({ where }),
    // Phase-5 library tables (all standard-pair, seeded + torn down here).
    () => adminClient.libraryFine.count({ where }),
    () => adminClient.bookReservation.count({ where }),
    () => adminClient.libraryLoan.count({ where }),
    () => adminClient.bookCopy.count({ where }),
    () => adminClient.bookTitle.count({ where }),
    () => adminClient.membershipRole.count({ where }),
    () => adminClient.institutionMembership.count({ where }),
    () => adminClient.institutionModule.count({ where }),
    // FEAT-004 Phase-3 classes MUTABLE tables (schedule_revisions is append-only
    // and never seeded by the generic loop, so it is not counted — audit_events
    // precedent). Counted SEQUENTIALLY (session-pooler client cap).
    () => adminClient.classEnrollment.count({ where }),
    () => adminClient.scheduledClass.count({ where }),
    () => adminClient.facultyAssignment.count({ where }),
    () => adminClient.timetable.count({ where }),
    () => adminClient.subject.count({ where }),
    () => adminClient.classSection.count({ where }),
    () => adminClient.course.count({ where }),
    () => adminClient.facultyProfile.count({ where }),
    // FEAT-003 academics mutable tables (the revision table is append-only and
    // not seeded here, so it is not counted — audit_events precedent).
    () => adminClient.academicCalendarDay.count({ where }),
    () => adminClient.academicTerm.count({ where }),
    () => adminClient.academicSession.count({ where }),
    () => adminClient.program.count({ where }),
    // FEAT-003 student_documents (standard pair, seeded + torn down here). The
    // append-only student_profile_history is NOT seeded/counted — audit_events
    // precedent.
    () => adminClient.studentDocument.count({ where }),
    () => adminClient.gatePass.count({ where }),
    () => adminClient.studentProfile.count({ where }),
    () => adminClient.user.count({ where }),
    () => adminClient.department.count({ where }),
    () => adminClient.exitReason.count({ where }),
    () => adminClient.gate.count({ where }),
    () => adminClient.institution.count({ where: { id: { startsWith: PREFIX } } }),
  ];
  let total = 0;
  for (const count of counters) {
    total += await withRetry(count);
  }
  return total;
}

export async function disconnect(): Promise<void> {
  await Promise.all([appClient.$disconnect(), adminClient.$disconnect()]);
}

/** Tables that MUST have RLS enabled + forced (tenancy plan RLS set). */
export const RLS_TABLES = [
  "departments",
  "users",
  "gates",
  "exit_reasons",
  "guard_shifts",
  "emergency_alerts",
  "academic_calendar_days",
  "institution_configs",
  "allowance_policies",
  "student_profiles",
  "hod_profiles",
  "guard_profiles",
  "gate_passes",
  "gate_events",
  "guard_gate_assignments",
  "emergency_overrides",
  "reliability_score_snapshots",
  "notifications",
  "audit_logs",
  "institution_memberships",
  "membership_roles",
  // FEAT-003 new tables (design §9.3).
  "audit_events",
  "support_grants",
  // Module-system table (design §9.1) — uses the default policy pair.
  "institution_modules",
  // FEAT-003 academics tables (design §9/§10.1). sessions/terms/programs use the
  // default modify pair; the revision table is append-only (EXPECTED_POLICIES).
  "academic_sessions",
  "academic_terms",
  "programs",
  "academic_calendar_day_revisions",
  // FEAT-003 SIS tables (design §9.3). student_documents uses the default modify
  // pair; student_profile_history is append-only (EXPECTED_POLICIES below).
  "student_profile_history",
  "student_documents",
  // FEAT-004 Phase-3 classes tables (design §6). The eight mutable tables use the
  // default modify pair; schedule_revisions is append-only (EXPECTED_POLICIES).
  "courses",
  "subjects",
  "class_sections",
  "class_enrollments",
  "faculty_profiles",
  "faculty_assignments",
  "timetables",
  "scheduled_classes",
  "schedule_revisions",
  // Phase-4 attendance tables (design §9/§10). The three mutable tables use the
  // default modify pair; attendance_record_history is append-only (EXPECTED_POLICIES).
  "attendance_sessions",
  "attendance_records",
  "attendance_corrections",
  "attendance_record_history",
  // Phase-5 library tables (design §3). All five use the default modify pair —
  // no append-only table this phase, so none appears in EXPECTED_POLICIES.
  "book_titles",
  "book_copies",
  "library_loans",
  "book_reservations",
  "library_fines",
  // Phase-6 admissions tables (design §5). The five standard tables + the join
  // use the default modify pair; application_reviews is append-only (EXPECTED_POLICIES).
  "admission_campaigns",
  "admission_campaign_programs",
  "applications",
  "application_documents",
  "admission_offers",
  "enrollments",
  "application_reviews",
  // FEAT-004 Phase-7 fees tables (design §D.2/§D.3/§D.4). The four
  // mutable/guarded tables (fee_structures, fee_components, student_charges,
  // payment_transactions) use the default modify pair — the column-guard triggers
  // on student_charges/payment_transactions enforce immutability at the row level,
  // NOT via an append-only RLS policy, so they still carry tenant_isolation_modify.
  // The three fully INSERT-only tables (payment_allocations, receipts,
  // processed_webhook_events) are append-only (EXPECTED_POLICIES).
  "fee_structures",
  "fee_components",
  "student_charges",
  "payment_transactions",
  "payment_allocations",
  "receipts",
  "processed_webhook_events",
  // Phase-7 fees slice 7.1 (design §E.1/§E.2). concession_definitions + refunds
  // use the default modify pair (refunds carries a column-guard trigger that
  // enforces immutability at the row level, like payment_transactions). The four
  // INSERT-only tables are append-only (EXPECTED_POLICIES below).
  "concession_definitions",
  "student_concessions",
  "concession_credits",
  "refunds",
  "refund_reversals",
  "adjustments",
  // Phase-8 exams tables (design §7.3). The seven mutable/column-guard tables
  // (examinations, grading_schemes, grade_bands, exam_schedules, candidates,
  // assessments, marks_records) use the default modify pair — the column-guard
  // triggers on examinations/marks_records enforce immutability at the row level,
  // NOT via an append-only RLS policy, so they still carry tenant_isolation_modify.
  // The three INSERT-only tables are append-only (EXPECTED_POLICIES).
  "examinations",
  "grading_schemes",
  "grade_bands",
  "exam_schedules",
  "candidates",
  "assessments",
  "marks_records",
  "marks_record_history",
  "result_publications",
  "result_snapshots",
  // Phase-8 slice 8.2: reeval_requests (column-guard class) uses the default
  // modify pair (ABSENT from EXPECTED_POLICIES). result_publications moves from
  // the append-only pair to the default modify pair in 8.2 (its immutability is
  // now a column guard), so its EXPECTED_POLICIES entry is REMOVED below.
  "reeval_requests",
  // Phase-9.1 Faculty Management tables (design §B.2). The three mutable tables
  // (faculty_qualifications, faculty_workload_policies, faculty_workloads) use the
  // default modify pair; faculty_teaching_history is append-only (EXPECTED_POLICIES).
  "faculty_qualifications",
  "faculty_workload_policies",
  "faculty_workloads",
  "faculty_teaching_history",
  // Phase-9.2 HR Management tables (design §10). The six mutable/guarded tables
  // (hr_employees, hr_contracts, hr_leave_policies, hr_leave_applications,
  // hr_shifts, hr_employee_attendance) use the default modify pair — the
  // column-guard triggers on hr_contracts/hr_leave_applications enforce
  // immutability at the row level, NOT via an append-only RLS policy, so they
  // still carry tenant_isolation_modify. hr_employee_attendance_history is
  // STRICTLY append-only (EXPECTED_POLICIES below).
  "hr_employees",
  "hr_contracts",
  "hr_leave_policies",
  "hr_leave_applications",
  "hr_shifts",
  "hr_employee_attendance",
  "hr_employee_attendance_history",
  // Phase-9.3 Hostel Management tables (design §B.2). The five mutable/guarded
  // tables (hostel_buildings, hostel_rooms, hostel_room_allocations,
  // hostel_leave_applications, hostel_maintenance_requests) use the default
  // modify pair — the column-guard triggers on the three lifecycle tables enforce
  // immutability at the row level, NOT via an append-only RLS policy, so they
  // still carry tenant_isolation_modify. hostel_check_events is STRICTLY
  // append-only (EXPECTED_POLICIES below).
  "hostel_buildings",
  "hostel_rooms",
  "hostel_room_allocations",
  "hostel_leave_applications",
  "hostel_maintenance_requests",
  "hostel_check_events",
  // Phase-9.4 Transport Management tables (design §B.1). ALL EIGHT use the
  // default modify pair — the column-guard triggers on
  // transport_route_assignments / transport_enrollments /
  // transport_vehicle_maintenance_requests enforce forward-only immutability at
  // the row level, NOT via an append-only RLS policy, so they still carry
  // tenant_isolation_modify. There is NO append-only transport table this phase,
  // so NONE appears in EXPECTED_POLICIES (they all fall through to
  // DEFAULT_POLICIES).
  "transport_vehicles",
  "transport_drivers",
  "transport_routes",
  "transport_route_stops",
  "transport_route_assignments",
  "transport_enrollments",
  "transport_vehicle_maintenance_requests",
  "transport_route_schedules",
  // Phase-9.5 Inventory & Assets Management tables (design §B.1). The five
  // mutable/guarded tables (inventory_asset_categories, inventory_assets,
  // inventory_stock_items, inventory_maintenance_requests,
  // inventory_audit_sessions) use the default modify pair — the column-guard
  // triggers on assets/maintenance/audit_sessions enforce lifecycle immutability
  // at the row level, NOT via an append-only RLS policy, so they still carry
  // tenant_isolation_modify. The four ledgers (inventory_custody_transfers,
  // inventory_stock_movements, inventory_audit_lines, inventory_disposals) are
  // STRICTLY append-only (EXPECTED_POLICIES below).
  "inventory_asset_categories",
  "inventory_assets",
  "inventory_stock_items",
  "inventory_maintenance_requests",
  "inventory_audit_sessions",
  "inventory_custody_transfers",
  "inventory_stock_movements",
  "inventory_audit_lines",
  "inventory_disposals",
  // Phase-9.6 Service Requests Management tables (design §8.4). The three
  // mutable/guarded tables (service_request_types, service_request_field_definitions,
  // service_requests) carry the default modify pair — the service_request_status_guard
  // column-guard trigger enforces lifecycle immutability at the row level, NOT via
  // an append-only RLS policy, so it still carries tenant_isolation_modify. The two
  // ledgers (service_request_activities, service_request_feedback) are STRICTLY
  // append-only (EXPECTED_POLICIES below).
  "service_request_types",
  "service_request_field_definitions",
  "service_requests",
  "service_request_activities",
  "service_request_feedback",
  // Phase-9.7 Document Management tables (design §6/§13.g). The three
  // mutable/guarded tables (document_retention_policies, documents,
  // document_access_grants) carry the default modify pair — the
  // document_status_guard column-guard trigger enforces lifecycle immutability at
  // the row level, NOT via an append-only RLS policy, so documents still carries
  // tenant_isolation_modify. The two ledgers (document_versions,
  // document_access_logs) are STRICTLY append-only (EXPECTED_POLICIES below).
  "document_retention_policies",
  "documents",
  "document_access_grants",
  "document_versions",
  "document_access_logs",
  // Notice board: all three carry the default pair (the guards are column/transition
  // guard triggers, not append-only policies).
  "notices",
  "notice_recipients",
  "notice_attachments",
  // Guardians: all four carry the default pair (guards are column/transition
  // triggers, not append-only policies).
  "guardian_profiles",
  "guardian_links",
  "guardian_settings",
  "guardian_overdue_alerts",
] as const;

/**
 * Per-table expected RLS policy-name set (design §9.3). The standard tenant pair
 * is {tenant_isolation_select, tenant_isolation_modify}; the two FEAT-003 tables
 * are special cases. NO inert *_platform_all TO-postgres policy is listed (they
 * are not created — a BYPASSRLS role ignores them). Only load-bearing policies
 * that bind campass_app appear here.
 */
export const EXPECTED_POLICIES: Record<string, readonly string[]> = {
  audit_events: ["tenant_isolation_select", "audit_events_tenant_insert"],
  support_grants: ["support_grants_tenant_read"],
  // FEAT-003: the calendar-revision table is append-only (design §4.3/§10.1) —
  // the audit_events pair, NOT the default modify pair.
  academic_calendar_day_revisions: [
    "tenant_isolation_select",
    "academic_calendar_day_revisions_tenant_insert",
  ],
  // FEAT-003: student_profile_history is append-only (design §4.3/§10.1) — the
  // SELECT + INSERT pair, NO modify policy. student_documents is deliberately
  // ABSENT here so it falls through to DEFAULT_POLICIES (the standard pair).
  student_profile_history: [
    "tenant_isolation_select",
    "student_profile_history_tenant_insert",
  ],
  // FEAT-004: schedule_revisions is append-only (design §6.9) — the SELECT +
  // INSERT pair, NO modify policy. All eight other Phase-3 tables are deliberately
  // ABSENT here so they fall through to DEFAULT_POLICIES (the standard pair).
  schedule_revisions: [
    "tenant_isolation_select",
    "schedule_revisions_tenant_insert",
  ],
  // Phase-4: attendance_record_history is append-only (design §10) — the SELECT +
  // INSERT pair, NO modify policy. The three mutable attendance tables are
  // deliberately ABSENT here so they fall through to DEFAULT_POLICIES.
  attendance_record_history: [
    "tenant_isolation_select",
    "attendance_record_history_tenant_insert",
  ],
  // FEAT-004: application_reviews is append-only (design §5) — the SELECT +
  // INSERT pair, NO modify policy. The other five Phase-6 tables + the join are
  // deliberately ABSENT here so they fall through to DEFAULT_POLICIES.
  application_reviews: [
    "tenant_isolation_select",
    "application_reviews_tenant_insert",
  ],
  // FEAT-004: the three fully INSERT-only fees tables are append-only (design
  // §D.3) — the SELECT + INSERT pair, NO modify policy. The four
  // mutable/guarded fees tables are deliberately ABSENT here so they fall through
  // to DEFAULT_POLICIES (the standard pair).
  payment_allocations: [
    "tenant_isolation_select",
    "payment_allocations_tenant_insert",
  ],
  receipts: ["tenant_isolation_select", "receipts_tenant_insert"],
  processed_webhook_events: [
    "tenant_isolation_select",
    "processed_webhook_events_tenant_insert",
  ],
  // Phase-7 fees slice 7.1: the four INSERT-only ledger tables are append-only
  // (design §E.2.g) — the SELECT + INSERT pair, NO modify policy.
  // concession_definitions + refunds are deliberately ABSENT here so they fall
  // through to DEFAULT_POLICIES (refunds's row immutability is a column guard,
  // not an append-only RLS policy — the payment_transactions precedent).
  student_concessions: [
    "tenant_isolation_select",
    "student_concessions_tenant_insert",
  ],
  concession_credits: [
    "tenant_isolation_select",
    "concession_credits_tenant_insert",
  ],
  refund_reversals: [
    "tenant_isolation_select",
    "refund_reversals_tenant_insert",
  ],
  adjustments: ["tenant_isolation_select", "adjustments_tenant_insert"],
  // Phase-8 exams: marks_record_history + result_snapshots stay strictly
  // append-only (design §7.4) — the SELECT + INSERT pair, NO modify policy. The
  // seven mutable/column-guard exam tables + reeval_requests are deliberately
  // ABSENT here so they fall through to DEFAULT_POLICIES (examinations /
  // marks_records / reeval_requests row immutability is a column guard, not an
  // append-only RLS policy — the payment_transactions precedent). Slice 8.2
  // additionally moves result_publications from the append-only pair to the
  // default modify pair (its immutability is now the result_publications_guard
  // column guard), so it too is ABSENT here and falls through to DEFAULT_POLICIES.
  marks_record_history: [
    "tenant_isolation_select",
    "marks_record_history_tenant_insert",
  ],
  result_snapshots: [
    "tenant_isolation_select",
    "result_snapshots_tenant_insert",
  ],
  // Phase-9.1: faculty_teaching_history is STRICTLY append-only (design §B.2.4) —
  // the SELECT + INSERT pair, NO modify policy. The three mutable faculty tables
  // are deliberately ABSENT here so they fall through to DEFAULT_POLICIES.
  faculty_teaching_history: [
    "tenant_isolation_select",
    "faculty_teaching_history_tenant_insert",
  ],
  // Phase-9.2: hr_employee_attendance_history is STRICTLY append-only (design
  // §10) — the SELECT + INSERT pair, NO modify policy. The six mutable/guarded HR
  // tables are deliberately ABSENT here so they fall through to DEFAULT_POLICIES
  // (the column-guard triggers on hr_contracts/hr_leave_applications enforce
  // immutability at the row level, not via an append-only RLS policy — the
  // payment_transactions precedent).
  hr_employee_attendance_history: [
    "tenant_isolation_select",
    "hr_employee_attendance_history_tenant_insert",
  ],
  // Phase-9.3: hostel_check_events is STRICTLY append-only (design §B.2) — the
  // SELECT + INSERT pair, NO modify policy. The five mutable/guarded hostel
  // tables are deliberately ABSENT here so they fall through to DEFAULT_POLICIES
  // (their lifecycle immutability is a column guard, not an append-only RLS
  // policy — the examinations / marks_records precedent).
  hostel_check_events: [
    "tenant_isolation_select",
    "hostel_check_events_tenant_insert",
  ],
  // Phase-9.5: the four inventory ledgers are STRICTLY append-only (design §B.3)
  // — the SELECT + INSERT pair, NO modify policy. The five mutable/guarded
  // inventory tables are deliberately ABSENT here so they fall through to
  // DEFAULT_POLICIES (their lifecycle immutability is a column guard, not an
  // append-only RLS policy — the examinations / transport precedent).
  inventory_custody_transfers: [
    "tenant_isolation_select",
    "inventory_custody_transfers_tenant_insert",
  ],
  inventory_stock_movements: [
    "tenant_isolation_select",
    "inventory_stock_movements_tenant_insert",
  ],
  inventory_audit_lines: [
    "tenant_isolation_select",
    "inventory_audit_lines_tenant_insert",
  ],
  inventory_disposals: [
    "tenant_isolation_select",
    "inventory_disposals_tenant_insert",
  ],
  // Phase-9.6: the two service-requests ledgers are STRICTLY append-only (design
  // §8.4) — the SELECT + INSERT pair, NO modify policy. The three mutable/guarded
  // service-requests tables are deliberately ABSENT here so they fall through to
  // DEFAULT_POLICIES (their lifecycle immutability is a column guard, not an
  // append-only RLS policy — the inventory / transport precedent).
  service_request_activities: [
    "tenant_isolation_select",
    "service_request_activities_tenant_insert",
  ],
  service_request_feedback: [
    "tenant_isolation_select",
    "service_request_feedback_tenant_insert",
  ],
  // Phase-9.7: the two document ledgers are STRICTLY append-only (design §13.g) —
  // the SELECT + INSERT pair, NO modify policy. The three mutable/guarded
  // document tables are deliberately ABSENT here so they fall through to
  // DEFAULT_POLICIES (documents's lifecycle immutability is a column guard, not an
  // append-only RLS policy — the service-requests / inventory precedent).
  document_versions: [
    "tenant_isolation_select",
    "document_versions_tenant_insert",
  ],
  document_access_logs: [
    "tenant_isolation_select",
    "document_access_logs_tenant_insert",
  ],
};

/** The default policy pair every non-special table must carry. */
export const DEFAULT_POLICIES = [
  "tenant_isolation_select",
  "tenant_isolation_modify",
] as const;
