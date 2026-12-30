const express = require('express');
const {
  platformAuth,
  requirePlatformPermission,
  requireAnyPlatformPermission,
  platformCsrfProtection,
} = require('../middleware/platformAuth');
const { createActionRateLimiter } = require('../middleware/rateLimiter');
const platformController = require('../controllers/platform/platformController');
const opsController = require('../controllers/platform/opsController');
const departmentController = require('../controllers/platform/departmentController');
const recruitmentController = require('../controllers/platform/recruitmentController');
const staffLifecycleController = require('../controllers/platform/staffLifecycleController');
const p3Controller = require('../controllers/platform/attendanceLeaveWorktimeController');
const financeController = require('../controllers/platform/financeController');

const router = express.Router();
router.use(platformCsrfProtection);

const platformRefreshRateLimiter = createActionRateLimiter({
  prefix: 'plat-refresh',
  maxRequests: 40,
  windowSeconds: 15 * 60,
  message: 'Too many token refresh attempts. Please sign in again.',
});

const platformMfaEnrollRateLimiter = createActionRateLimiter({
  prefix: 'plat-mfa-enroll',
  maxRequests: 30,
  windowSeconds: 15 * 60,
  message: 'Too many MFA enrollment attempts. Please try again later.',
});

const platformMfaVerifyRateLimiter = createActionRateLimiter({
  prefix: 'plat-mfa-verify',
  maxRequests: 40,
  windowSeconds: 15 * 60,
  message: 'Too many MFA verification attempts. Please try again later.',
});

const platformMfaRecoveryRateLimiter = createActionRateLimiter({
  prefix: 'plat-mfa-recover',
  maxRequests: 20,
  windowSeconds: 15 * 60,
  message: 'Too many MFA recovery attempts. Please try again later.',
});

const contactRevealRateLimiter = createActionRateLimiter({
  prefix: 'plat-contact-reveal',
  maxRequests: 20,
  windowSeconds: 15 * 60,
  byUser: true,
  message: 'Too many contact reveal requests. Please wait before trying again.',
});

const sensitiveConfirmRateLimiter = createActionRateLimiter({
  prefix: 'plat-pwd-conf',
  maxRequests: 15,
  windowSeconds: 15 * 60,
  byUser: true,
  byIp: false,
  message: 'Too many sensitive security confirmations. Please wait before trying again.',
});

const deptGovernanceRateLimiter = createActionRateLimiter({
  prefix: 'plat-dept-gov',
  maxRequests: 30,
  windowSeconds: 15 * 60,
  byUser: true,
  byIp: false,
  message: 'Too many department governance confirmations. Please wait before trying again.',
});

const invitationVerifyRateLimiter = createActionRateLimiter({
  prefix: 'plat-inv-verify',
  maxRequests: 15,
  windowSeconds: 15 * 60,
  message: 'Too many invitation verification attempts. Please try again later.',
});

const invitationAcceptRateLimiter = createActionRateLimiter({
  prefix: 'plat-inv-accept',
  maxRequests: 10,
  windowSeconds: 15 * 60,
  message: 'Too many invitation acceptance attempts. Please try again later.',
});

// Dedicated Platform Staff Auth Lifecycle (strictly separate from consumer /api/auth)
router.post('/auth/login', platformController.login);
router.post('/auth/mfa/enroll/start', platformMfaEnrollRateLimiter, platformController.mfaEnrollStart);
router.post('/auth/mfa/enroll/confirm', platformMfaEnrollRateLimiter, platformController.mfaEnrollConfirm);
router.post('/auth/mfa/verify', platformMfaVerifyRateLimiter, platformController.mfaVerify);
router.post('/auth/mfa/recovery', platformMfaRecoveryRateLimiter, platformController.mfaRecover);
router.get('/auth/mfa/status', platformAuth, platformController.mfaStatus);
router.post(
  '/auth/mfa/recovery-codes/regenerate',
  platformAuth,
  sensitiveConfirmRateLimiter,
  platformController.mfaRegenerateRecoveryCodes
);
router.post('/auth/mfa/disable', platformAuth, sensitiveConfirmRateLimiter, platformController.mfaDisable);
router.post(
  '/auth/mfa/staff/:staffId/enrollment-token',
  platformAuth,
  sensitiveConfirmRateLimiter,
  requirePlatformPermission('platform.staff.mfa.enroll.authorize'),
  platformController.mfaAuthorizeStaffEnrollment
);
router.post(
  '/auth/mfa/staff/:staffId/reset',
  platformAuth,
  sensitiveConfirmRateLimiter,
  requirePlatformPermission('platform.staff.mfa.reset'),
  platformController.mfaResetStaff
);
router.get('/auth/csrf', platformRefreshRateLimiter, platformController.getCsrfSession);
router.post('/auth/refresh', platformRefreshRateLimiter, platformController.refresh);
router.post('/auth/logout', platformAuth, platformController.logout);
router.post('/auth/logout-all', platformAuth, platformController.logoutAll);
router.post(
  '/auth/change-required-password',
  platformAuth,
  sensitiveConfirmRateLimiter,
  platformController.changeRequiredPassword
);
router.get('/auth/me', platformAuth, platformController.me);
router.post(
  '/auth/sessions/revoke-staff/:staffId',
  platformAuth,
  requirePlatformPermission('platform.sessions.revoke'),
  platformController.revokeStaffSessions
);

// Non-financial isolated directory search, export, summary & audited contact reveal
router.get(
  '/users',
  platformAuth,
  requirePlatformPermission('platform.users.read'),
  platformController.listUsersDirectory
);

router.get(
  '/users/export',
  platformAuth,
  requirePlatformPermission('platform.users.read'),
  platformController.exportUsersDirectory
);

router.get(
  '/users/:userId/summary',
  platformAuth,
  requirePlatformPermission('platform.users.read'),
  platformController.getUserNonFinancialSummary
);

router.post(
  '/users/:userId/contact/reveal',
  platformAuth,
  requirePlatformPermission('platform.users.read', 'platform.users.contact.reveal'),
  contactRevealRateLimiter,
  platformController.revealUserContact
);

router.get(
  '/audit-logs',
  platformAuth,
  requirePlatformPermission('platform.audit.read'),
  platformController.listAuditLogs
);

// Isolated support ticket internal notes (never exposed to consumer /api/support)
router.get(
  '/support/tickets/:ticketId/internal-notes',
  platformAuth,
  requirePlatformPermission('platform.support.internal_note'),
  platformController.listSupportTicketInternalNotes
);

router.post(
  '/support/tickets/:ticketId/internal-notes',
  platformAuth,
  requirePlatformPermission('platform.support.internal_note'),
  platformController.addSupportTicketInternalNote
);

// Overview & Non-Financial Analytics
router.get(
  '/analytics/overview',
  platformAuth,
  requirePlatformPermission('platform.analytics.read'),
  opsController.getAnalyticsOverview
);

// Directory, Organizers, Chits & Account Governance (Zero financial leakage)
router.post(
  '/users/:userId/status',
  platformAuth,
  requirePlatformPermission('platform.users.status.write'),
  opsController.updateUserStatus
);
router.get(
  '/organizers',
  platformAuth,
  requirePlatformPermission('platform.organizers.read'),
  opsController.listOrganizers
);
router.get(
  '/organizers/:userId',
  platformAuth,
  requirePlatformPermission('platform.organizers.read'),
  opsController.getOrganizerDetail
);
router.get(
  '/chits',
  platformAuth,
  requirePlatformPermission('platform.chits.read'),
  opsController.listChits
);
router.get(
  '/chits/:chitId',
  platformAuth,
  requirePlatformPermission('platform.chits.read'),
  opsController.getChitDetail
);

// Staff & RBAC Management
router.get(
  '/staff/roles-permissions',
  platformAuth,
  requirePlatformPermission('platform.staff.read'),
  opsController.listRolesPermissions
);
router.get('/staff', platformAuth, requirePlatformPermission('platform.staff.read'), opsController.listStaff);
router.get('/staff/:staffId', platformAuth, requirePlatformPermission('platform.staff.read'), opsController.getStaffDetail);
router.post(
  '/staff',
  platformAuth,
  sensitiveConfirmRateLimiter,
  requirePlatformPermission('platform.staff.manage'),
  opsController.createStaff
);
router.patch('/staff/:staffId', platformAuth, requirePlatformPermission('platform.staff.manage'), opsController.updateStaff);
router.put(
  '/staff/:staffId/permissions',
  platformAuth,
  sensitiveConfirmRateLimiter,
  requirePlatformPermission('platform.staff.manage'),
  opsController.setStaffPermissions
);

// Support Ticket Operations & Feedback Governance
router.get(
  '/support/staff-assignees',
  platformAuth,
  requireAnyPlatformPermission('platform.support.read', 'platform.feedback.manage'),
  opsController.listSupportAssignees
);
router.get(
  '/support/tickets',
  platformAuth,
  requirePlatformPermission('platform.support.read'),
  opsController.listTickets
);
router.get(
  '/support/tickets/:ticketId',
  platformAuth,
  requirePlatformPermission('platform.support.read'),
  opsController.getTicketDetail
);
router.post(
  '/support/tickets/:ticketId/reply',
  platformAuth,
  requirePlatformPermission('platform.support.reply'),
  opsController.replyTicket
);
router.patch(
  '/support/tickets/:ticketId/assign',
  platformAuth,
  requirePlatformPermission('platform.support.reply'),
  opsController.assignTicket
);
router.patch(
  '/support/tickets/:ticketId/status',
  platformAuth,
  requirePlatformPermission('platform.support.reply'),
  opsController.updateTicketStatus
);

router.get('/feedback', platformAuth, requirePlatformPermission('platform.feedback.read'), opsController.listFeedback);
router.post('/feedback', platformAuth, requirePlatformPermission('platform.feedback.manage'), opsController.createFeedback);
router.patch(
  '/feedback/:feedbackId',
  platformAuth,
  requirePlatformPermission('platform.feedback.manage'),
  opsController.updateFeedback
);

// Communications, Templates, Campaigns & Workflows
router.get(
  '/comms/channels',
  platformAuth,
  requireAnyPlatformPermission(
    'platform.comms.send_individual',
    'platform.campaigns.manage',
    'platform.campaigns.approve',
    'platform.campaigns.reconcile',
    'platform.workflows.manage',
    'platform.analytics.read'
  ),
  opsController.getChannelsStatus
);
router.get(
  '/comms/templates',
  platformAuth,
  requireAnyPlatformPermission(
    'platform.comms.send_individual',
    'platform.campaigns.manage',
    'platform.campaigns.approve',
    'platform.workflows.manage'
  ),
  opsController.listTemplates
);
router.post(
  '/comms/templates',
  platformAuth,
  requireAnyPlatformPermission('platform.campaigns.manage', 'platform.workflows.manage'),
  opsController.createTemplate
);
router.get(
  '/comms/outreach-logs',
  platformAuth,
  requireAnyPlatformPermission('platform.comms.send_individual', 'platform.users.read'),
  opsController.listOutreachLogs
);
router.post(
  '/comms/users/:userId/message',
  platformAuth,
  requirePlatformPermission('platform.comms.send_individual'),
  opsController.sendIndividualMessage
);
router.get('/comms/call-logs', platformAuth, requirePlatformPermission('platform.comms.call_log'), opsController.listCallLogs);
router.post(
  '/comms/users/:userId/call-logs',
  platformAuth,
  requirePlatformPermission('platform.comms.call_log'),
  opsController.createCallLog
);
router.get(
  '/comms/campaigns',
  platformAuth,
  requireAnyPlatformPermission('platform.campaigns.manage', 'platform.campaigns.approve', 'platform.campaigns.reconcile'),
  opsController.listCampaigns
);
router.post(
  '/comms/campaigns',
  platformAuth,
  requirePlatformPermission('platform.campaigns.manage'),
  opsController.createCampaign
);
router.post(
  '/comms/campaigns/:campaignId/estimate',
  platformAuth,
  requireAnyPlatformPermission('platform.campaigns.manage', 'platform.campaigns.approve'),
  opsController.estimateCampaign
);
router.post(
  '/comms/campaigns/:campaignId/submit',
  platformAuth,
  requirePlatformPermission('platform.campaigns.manage'),
  opsController.submitCampaign
);
router.post(
  '/comms/campaigns/:campaignId/approve',
  platformAuth,
  requirePlatformPermission('platform.campaigns.approve'),
  opsController.approveCampaign
);
router.post(
  '/comms/campaigns/:campaignId/reject',
  platformAuth,
  requirePlatformPermission('platform.campaigns.approve'),
  opsController.rejectCampaign
);
router.post(
  '/comms/campaigns/:campaignId/cancel',
  platformAuth,
  requireAnyPlatformPermission('platform.campaigns.manage', 'platform.campaigns.approve'),
  opsController.cancelCampaign
);
router.post(
  '/comms/campaigns/:campaignId/dispatch',
  platformAuth,
  requireAnyPlatformPermission('platform.campaigns.manage', 'platform.campaigns.approve'),
  opsController.dispatchCampaign
);
router.get(
  '/comms/campaigns/:campaignId/recipients',
  platformAuth,
  requireAnyPlatformPermission('platform.campaigns.manage', 'platform.campaigns.approve', 'platform.campaigns.reconcile'),
  opsController.listCampaignRecipients
);
router.post(
  '/comms/campaigns/:campaignId/reconcile-lookup',
  platformAuth,
  requirePlatformPermission('platform.campaigns.reconcile'),
  opsController.reconcileCampaignLookup
);
router.post(
  '/comms/campaigns/:campaignId/recipients/:userId/resolve',
  platformAuth,
  requirePlatformPermission('platform.campaigns.reconcile'),
  opsController.resolveCampaignRecipient
);
router.get(
  '/comms/workflows',
  platformAuth,
  requireAnyPlatformPermission('platform.workflows.manage', 'platform.campaigns.approve'),
  opsController.listWorkflows
);
router.post(
  '/comms/workflows',
  platformAuth,
  requirePlatformPermission('platform.workflows.manage'),
  opsController.createWorkflow
);
router.patch(
  '/comms/workflows/:ruleId/toggle',
  platformAuth,
  requirePlatformPermission('platform.workflows.manage'),
  opsController.toggleWorkflow
);

// Department Management & Organisational Hierarchy
// Transfers & Tasks static prefixes MUST precede :departmentId routes
router.get(
  '/departments/transfers',
  platformAuth,
  requirePlatformPermission('platform.departments.transfers.read'),
  departmentController.listTransferRequests
);
router.post(
  '/departments/transfers',
  platformAuth,
  requirePlatformPermission('platform.departments.transfers.read'),
  departmentController.createTransferRequest
);
router.post(
  '/departments/transfers/:departmentTransferId/recommend',
  platformAuth,
  requirePlatformPermission('platform.departments.transfers.recommend'),
  departmentController.recommendTransferRequest
);
router.post(
  '/departments/transfers/:departmentTransferId/waive-manager',
  platformAuth,
  deptGovernanceRateLimiter,
  requirePlatformPermission('platform.departments.transfers.approve'),
  departmentController.waiveMissingManagerTransfer
);
router.post(
  '/departments/transfers/:departmentTransferId/decide',
  platformAuth,
  deptGovernanceRateLimiter,
  requirePlatformPermission('platform.departments.transfers.approve'),
  departmentController.decideTransferRequest
);
router.post(
  '/departments/transfers/:departmentTransferId/cancel',
  platformAuth,
  requirePlatformPermission('platform.departments.transfers.read'),
  departmentController.cancelTransferRequest
);

router.get(
  '/departments/tasks/:taskId/events',
  platformAuth,
  requirePlatformPermission('platform.departments.tasks.read'),
  departmentController.getTaskEvents
);
router.patch(
  '/departments/tasks/:taskId/status',
  platformAuth,
  requirePlatformPermission('platform.departments.tasks.read'),
  departmentController.updateTaskStatus
);
router.post(
  '/departments/tasks/:taskId/review',
  platformAuth,
  requirePlatformPermission('platform.departments.tasks.assign'),
  departmentController.reviewDepartmentTask
);
router.post(
  '/departments/tasks/:taskId/escalate',
  platformAuth,
  requirePlatformPermission('platform.departments.tasks.read'),
  departmentController.escalateDepartmentTask
);

router.get(
  '/departments',
  platformAuth,
  requirePlatformPermission('platform.departments.read'),
  departmentController.listDepartments
);
router.post(
  '/departments',
  platformAuth,
  requirePlatformPermission('platform.departments.manage'),
  departmentController.createDepartment
);
router.get(
  '/departments/:departmentId',
  platformAuth,
  requirePlatformPermission('platform.departments.read'),
  departmentController.getDepartmentDetail
);
router.patch(
  '/departments/:departmentId',
  platformAuth,
  requirePlatformPermission('platform.departments.manage'),
  departmentController.updateDepartment
);
router.put(
  '/departments/:departmentId/manager',
  platformAuth,
  deptGovernanceRateLimiter,
  requirePlatformPermission('platform.departments.manage'),
  departmentController.appointDepartmentManager
);
router.post(
  '/departments/:departmentId/deactivate',
  platformAuth,
  deptGovernanceRateLimiter,
  requirePlatformPermission('platform.departments.manage'),
  departmentController.deactivateDepartment
);
router.get(
  '/departments/:departmentId/hierarchy',
  platformAuth,
  requirePlatformPermission('platform.departments.read'),
  departmentController.getDepartmentHierarchy
);
router.get(
  '/departments/:departmentId/history',
  platformAuth,
  requireAnyPlatformPermission('platform.departments.read', 'platform.audit.read'),
  departmentController.getDepartmentHistory
);
router.get(
  '/departments/:departmentId/teams',
  platformAuth,
  requirePlatformPermission('platform.departments.read'),
  departmentController.listTeams
);
router.post(
  '/departments/:departmentId/teams',
  platformAuth,
  deptGovernanceRateLimiter,
  requirePlatformPermission('platform.departments.teams.manage'),
  departmentController.createTeam
);
router.patch(
  '/departments/:departmentId/teams/:teamId',
  platformAuth,
  deptGovernanceRateLimiter,
  requirePlatformPermission('platform.departments.teams.manage'),
  departmentController.updateTeam
);
router.get(
  '/departments/:departmentId/workload',
  platformAuth,
  requirePlatformPermission('platform.departments.tasks.read'),
  departmentController.getDepartmentWorkload
);
router.get(
  '/departments/:departmentId/tasks',
  platformAuth,
  requirePlatformPermission('platform.departments.tasks.read'),
  departmentController.listDepartmentTasks
);
router.post(
  '/departments/:departmentId/tasks',
  platformAuth,
  requirePlatformPermission('platform.departments.tasks.assign'),
  departmentController.createDepartmentTask
);

// Phase 2: Public Token-Gated Employee Invitation Onboarding (never exposes public signup)
router.post('/auth/invitation/verify', invitationVerifyRateLimiter, recruitmentController.verifyInvitationToken);
router.post('/auth/invitation/accept', invitationAcceptRateLimiter, recruitmentController.acceptInvitationToken);

// Phase 2: Recruitment, Hiring Requests, Candidates, Invitations & Retention
router.get(
  '/recruitment/hiring-requests',
  platformAuth,
  requirePlatformPermission('platform.recruitment.hiring.read'),
  recruitmentController.listHiringRequests
);
router.get(
  '/recruitment/hiring-requests/:requestId',
  platformAuth,
  requirePlatformPermission('platform.recruitment.hiring.read'),
  recruitmentController.getHiringRequestDetail
);
router.post(
  '/recruitment/hiring-requests',
  platformAuth,
  requirePlatformPermission('platform.recruitment.hiring.manage'),
  recruitmentController.createHiringRequest
);
router.patch(
  '/recruitment/hiring-requests/:requestId',
  platformAuth,
  requirePlatformPermission('platform.recruitment.hiring.manage'),
  recruitmentController.reviseHiringRequest
);
router.post(
  '/recruitment/hiring-requests/:requestId/owner-decision',
  platformAuth,
  sensitiveConfirmRateLimiter,
  requirePlatformPermission('platform.recruitment.hiring.approve'),
  recruitmentController.ownerDecideHiringRequest
);
router.get(
  '/recruitment/candidates',
  platformAuth,
  requirePlatformPermission('platform.recruitment.hiring.read'),
  recruitmentController.listCandidates
);
router.get(
  '/recruitment/candidates/:candidateId',
  platformAuth,
  requirePlatformPermission('platform.recruitment.hiring.read'),
  recruitmentController.getCandidateDetail
);
router.post(
  '/recruitment/hiring-requests/:requestId/candidates',
  platformAuth,
  requirePlatformPermission('platform.recruitment.hiring.manage'),
  recruitmentController.createCandidate
);
router.patch(
  '/recruitment/candidates/:candidateId/stage',
  platformAuth,
  requirePlatformPermission('platform.recruitment.hiring.manage'),
  recruitmentController.updateCandidateStage
);
router.post(
  '/recruitment/candidates/:candidateId/interviews',
  platformAuth,
  requirePlatformPermission('platform.recruitment.hiring.manage'),
  recruitmentController.addCandidateInterview
);
router.post(
  '/recruitment/candidates/:candidateId/submit-for-approval',
  platformAuth,
  requirePlatformPermission('platform.recruitment.hiring.manage'),
  recruitmentController.submitCandidateForOwnerApproval
);
router.post(
  '/recruitment/candidates/:candidateId/owner-decision',
  platformAuth,
  sensitiveConfirmRateLimiter,
  requirePlatformPermission('platform.recruitment.hiring.approve'),
  recruitmentController.ownerDecideCandidate
);
router.post(
  '/recruitment/candidates/:candidateId/legal-hold',
  platformAuth,
  requirePlatformPermission('platform.recruitment.hiring.manage'),
  recruitmentController.setCandidateLegalHold
);
router.get(
  '/recruitment/invitations',
  platformAuth,
  requirePlatformPermission('platform.recruitment.hiring.read'),
  recruitmentController.listInvitations
);
router.post(
  '/recruitment/candidates/:candidateId/invite',
  platformAuth,
  requirePlatformPermission('platform.recruitment.invitations.manage'),
  recruitmentController.issueCandidateInvitation
);
router.post(
  '/recruitment/invitations/:invitationId/revoke',
  platformAuth,
  requirePlatformPermission('platform.recruitment.invitations.manage'),
  recruitmentController.revokeCandidateInvitation
);
router.post(
  '/recruitment/pending-mfa/:staffId/cancel',
  platformAuth,
  sensitiveConfirmRateLimiter,
  requirePlatformPermission('platform.recruitment.hiring.approve'),
  recruitmentController.cancelPendingMfaHire
);
router.post(
  '/recruitment/retention/anonymize',
  platformAuth,
  requirePlatformPermission('platform.recruitment.hiring.approve'),
  recruitmentController.runCandidateRetentionAnonymization
);

// Phase 2: Staff Emergency Suspensions, Resignations, Terminations & Exit Checklists
router.get(
  '/staff-lifecycle/suspensions',
  platformAuth,
  requirePlatformPermission('platform.staff.lifecycle.read'),
  staffLifecycleController.listSuspensions
);
router.post(
  '/staff-lifecycle/suspensions',
  platformAuth,
  requirePlatformPermission('platform.staff.suspend.temporary'),
  staffLifecycleController.createEmergencySuspension
);
router.post(
  '/staff-lifecycle/suspensions/:suspensionId/owner-review',
  platformAuth,
  sensitiveConfirmRateLimiter,
  requirePlatformPermission('platform.staff.lifecycle.approve'),
  staffLifecycleController.reviewEmergencySuspension
);
router.get(
  '/staff-lifecycle/separations',
  platformAuth,
  requirePlatformPermission('platform.staff.lifecycle.read'),
  staffLifecycleController.listSeparations
);
router.post(
  '/staff-lifecycle/resignations',
  platformAuth,
  requirePlatformPermission('platform.staff.lifecycle.read'),
  staffLifecycleController.submitResignation
);
router.post(
  '/staff-lifecycle/terminations',
  platformAuth,
  requirePlatformPermission('platform.staff.terminate.recommend'),
  staffLifecycleController.submitTerminationRecommendation
);
router.post(
  '/staff-lifecycle/separations/:separationId/withdraw',
  platformAuth,
  requirePlatformPermission('platform.staff.lifecycle.read'),
  staffLifecycleController.withdrawSeparation
);
router.post(
  '/staff-lifecycle/separations/:separationId/owner-decision',
  platformAuth,
  sensitiveConfirmRateLimiter,
  requirePlatformPermission('platform.staff.lifecycle.approve'),
  staffLifecycleController.ownerDecideSeparation
);
router.get(
  '/staff-lifecycle/exits',
  platformAuth,
  requirePlatformPermission('platform.staff.lifecycle.read'),
  staffLifecycleController.listExitChecklists
);
router.patch(
  '/staff-lifecycle/exits/:exitId/items/:itemId',
  platformAuth,
  requireAnyPlatformPermission('platform.staff.lifecycle.approve', 'platform.recruitment.hiring.manage'),
  staffLifecycleController.updateExitItem
);
router.post(
  '/staff-lifecycle/exits/:exitId/close',
  platformAuth,
  sensitiveConfirmRateLimiter,
  requirePlatformPermission('platform.staff.lifecycle.approve'),
  staffLifecycleController.closeExitChecklist
);

// Phase 3: Attendance, Leave & Employee Work-Time Management
router.get('/attendance/me', platformAuth, requirePlatformPermission('platform.attendance.self'), p3Controller.getMyAttendance);
router.post('/attendance/check-in', platformAuth, requirePlatformPermission('platform.attendance.self'), p3Controller.checkIn);
router.post('/attendance/break/start', platformAuth, requirePlatformPermission('platform.attendance.self'), p3Controller.startBreak);
router.post('/attendance/break/end', platformAuth, requirePlatformPermission('platform.attendance.self'), p3Controller.endBreak);
router.post('/attendance/check-out', platformAuth, requirePlatformPermission('platform.attendance.self'), p3Controller.checkOut);
router.get('/attendance/team', platformAuth, requirePlatformPermission('platform.attendance.read'), p3Controller.listTeamAttendance);
router.post(
  '/attendance/:attendanceId/correct',
  platformAuth,
  sensitiveConfirmRateLimiter,
  requirePlatformPermission('platform.attendance.correct'),
  p3Controller.correctAttendance
);
router.get('/attendance/reports/monthly', platformAuth, requirePlatformPermission('platform.attendance.read'), p3Controller.getMonthlyAttendanceReport);
router.get('/attendance/schedules/departments', platformAuth, requirePlatformPermission('platform.attendance.read'), p3Controller.listDepartmentSchedules);
router.put(
  '/attendance/schedules/departments/:departmentId',
  platformAuth,
  sensitiveConfirmRateLimiter,
  requirePlatformPermission('platform.worktime.apps.manage'),
  p3Controller.upsertDepartmentSchedule
);
router.get('/attendance/schedules/staff', platformAuth, requirePlatformPermission('platform.attendance.read'), p3Controller.listStaffSchedules);
router.put(
  '/attendance/schedules/staff/:staffId',
  platformAuth,
  sensitiveConfirmRateLimiter,
  requirePlatformPermission('platform.worktime.apps.manage'),
  p3Controller.upsertStaffSchedule
);

router.get('/leave/me', platformAuth, requirePlatformPermission('platform.leave.self'), p3Controller.getMyLeave);
router.post('/leave/requests', platformAuth, requirePlatformPermission('platform.leave.self'), p3Controller.applyLeave);
router.post('/leave/requests/:leaveRequestId/cancel', platformAuth, requirePlatformPermission('platform.leave.self'), p3Controller.cancelLeave);
router.get('/leave/team', platformAuth, requirePlatformPermission('platform.leave.review'), p3Controller.listTeamLeave);
router.post('/leave/requests/:leaveRequestId/decision', platformAuth, requirePlatformPermission('platform.leave.review'), p3Controller.decideLeave);
router.get('/leave/holidays', platformAuth, requirePlatformPermission('platform.leave.self'), p3Controller.listHolidays);
router.post('/leave/holidays', platformAuth, requirePlatformPermission('platform.leave.holidays.manage'), p3Controller.createHoliday);
router.delete('/leave/holidays/:holidayId', platformAuth, requirePlatformPermission('platform.leave.holidays.manage'), p3Controller.deleteHoliday);
router.get('/leave/types', platformAuth, requirePlatformPermission('platform.leave.self'), p3Controller.listLeaveTypes);
router.put('/leave/types/:code', platformAuth, requirePlatformPermission('platform.leave.holidays.manage'), p3Controller.updateLeaveType);
router.get('/leave/reports/monthly', platformAuth, requirePlatformPermission('platform.leave.review'), p3Controller.getMonthlyLeaveReport);

router.get('/work-time/me', platformAuth, requirePlatformPermission('platform.worktime.self'), p3Controller.getMyWorkTime);
router.post('/work-time/sessions/start', platformAuth, requirePlatformPermission('platform.worktime.self'), p3Controller.startWorkSession);
router.post('/work-time/sessions/:sessionId/pause', platformAuth, requirePlatformPermission('platform.worktime.self'), p3Controller.pauseWorkSession);
router.post('/work-time/sessions/:sessionId/resume', platformAuth, requirePlatformPermission('platform.worktime.self'), p3Controller.resumeWorkSession);
router.post('/work-time/sessions/:sessionId/stop', platformAuth, requirePlatformPermission('platform.worktime.self'), p3Controller.stopWorkSession);
router.post('/work-time/sessions/:sessionId/events', platformAuth, requirePlatformPermission('platform.worktime.self'), p3Controller.ingestActivityEvents);
router.post('/work-time/manual', platformAuth, requirePlatformPermission('platform.worktime.self'), p3Controller.recordManualWorkTime);
router.post('/work-time/manual/:sessionId/ack', platformAuth, requirePlatformPermission('platform.worktime.read'), p3Controller.acknowledgeManualWorkTime);
router.post('/work-time/sessions/:sessionId/dispute', platformAuth, requirePlatformPermission('platform.worktime.self'), p3Controller.createSessionDispute);
router.get('/work-time/disputes', platformAuth, requirePlatformPermission('platform.worktime.read'), p3Controller.listDisputes);
router.post('/work-time/disputes/:disputeId/review', platformAuth, requirePlatformPermission('platform.worktime.read'), p3Controller.reviewDispute);
router.get('/work-time/reports/summary', platformAuth, requirePlatformPermission('platform.worktime.read'), p3Controller.getWorkTimeSummaryReport);
router.put(
  '/work-time/policy',
  platformAuth,
  sensitiveConfirmRateLimiter,
  requirePlatformPermission('platform.worktime.apps.manage'),
  p3Controller.updateWorkPolicy
);
router.get('/work-time/apps', platformAuth, requirePlatformPermission('platform.worktime.self'), p3Controller.listApprovedApps);
router.put(
  '/work-time/apps/:appKey',
  platformAuth,
  sensitiveConfirmRateLimiter,
  requirePlatformPermission('platform.worktime.apps.manage'),
  p3Controller.updateApprovedApp
);
router.post('/work-time/companion/pair', platformAuth, requirePlatformPermission('platform.worktime.self'), p3Controller.pairCompanionDevice);
router.post('/work-time/companion/devices/:deviceId/revoke', platformAuth, requirePlatformPermission('platform.worktime.self'), p3Controller.revokeCompanionDevice);
router.post(
  '/work-time/retention/run',
  platformAuth,
  sensitiveConfirmRateLimiter,
  requirePlatformPermission('platform.worktime.apps.manage'),
  p3Controller.runActivityRetention
);

// Phase 4: Company Finance, Budgets & Financial Approvals
router.get('/finance/overview', platformAuth, requireAnyPlatformPermission('platform.finance.read', 'platform.finance.manage'), financeController.getOverview);
router.get('/finance/budgets', platformAuth, requireAnyPlatformPermission('platform.finance.read', 'platform.finance.manage'), financeController.listBudgets);
router.post('/finance/budgets', platformAuth, sensitiveConfirmRateLimiter, requirePlatformPermission('platform.finance.manage'), financeController.createBudgetDirect);
router.get('/finance/budget-requests', platformAuth, requireAnyPlatformPermission('platform.finance.read', 'platform.finance.manage'), financeController.listBudgetRequests);
router.post('/finance/budget-requests', platformAuth, requirePlatformPermission('platform.finance.expense.submit'), financeController.submitBudgetRequest);
router.patch('/finance/budget-requests/:budgetRequestId', platformAuth, requirePlatformPermission('platform.finance.expense.submit'), financeController.reviseBudgetRequest);
router.post('/finance/budget-requests/:budgetRequestId/decision', platformAuth, sensitiveConfirmRateLimiter, requirePlatformPermission('platform.finance.manage'), financeController.decideBudgetRequest);

router.get('/finance/expenses', platformAuth, requireAnyPlatformPermission('platform.finance.read', 'platform.finance.payment.process', 'platform.finance.manage'), financeController.listExpenses);
router.post('/finance/expenses', platformAuth, requirePlatformPermission('platform.finance.expense.submit'), financeController.submitExpense);
router.post('/finance/expenses/:expenseId/decision', platformAuth, sensitiveConfirmRateLimiter, requireAnyPlatformPermission('platform.finance.expense.approve_delegated', 'platform.finance.manage'), financeController.decideExpense);
router.post('/finance/expenses/:expenseId/cancel', platformAuth, requireAnyPlatformPermission('platform.finance.expense.submit', 'platform.finance.manage'), financeController.cancelApprovedExpense);
router.post('/finance/expenses/:expenseId/assign-payment', platformAuth, sensitiveConfirmRateLimiter, requirePlatformPermission('platform.finance.manage'), financeController.assignExpensePayment);
router.post('/finance/expenses/:expenseId/payments', platformAuth, sensitiveConfirmRateLimiter, requireAnyPlatformPermission('platform.finance.payment.process', 'platform.finance.manage'), financeController.processExpensePayment);
router.post('/finance/payments/:paymentId/corrections', platformAuth, requireAnyPlatformPermission('platform.finance.payment.process', 'platform.finance.manage'), financeController.requestPaymentCorrection);
router.post('/finance/payment-corrections/:correctionId/decision', platformAuth, sensitiveConfirmRateLimiter, requirePlatformPermission('platform.finance.manage'), financeController.decidePaymentCorrection);
router.post('/finance/expenses/:expenseId/reversals', platformAuth, sensitiveConfirmRateLimiter, requireAnyPlatformPermission('platform.finance.payment.process', 'platform.finance.manage'), financeController.initiateExpenseReversal);
router.post('/finance/reversals/:reversalId/decision', platformAuth, sensitiveConfirmRateLimiter, requirePlatformPermission('platform.finance.manage'), financeController.decideExpenseReversal);

router.get('/finance/vendors', platformAuth, requireAnyPlatformPermission('platform.finance.read', 'platform.finance.expense.submit', 'platform.finance.manage'), financeController.listVendors);
router.post('/finance/vendors', platformAuth, requireAnyPlatformPermission('platform.finance.expense.submit', 'platform.finance.manage'), financeController.createVendor);
router.post('/finance/vendor-credits', platformAuth, requireAnyPlatformPermission('platform.finance.payment.process', 'platform.finance.manage'), financeController.createVendorCredit);
router.post('/finance/vendor-credits/:creditId/utilize', platformAuth, requireAnyPlatformPermission('platform.finance.payment.process', 'platform.finance.manage'), financeController.utilizeVendorCredit);

router.post('/finance/recurring-templates', platformAuth, requirePlatformPermission('platform.finance.manage'), financeController.createRecurringTemplate);
router.post('/finance/recurring-templates/generate', platformAuth, requirePlatformPermission('platform.finance.manage'), financeController.generateRecurringExpenses);
router.post('/finance/recurring-templates/:templateId/amount-changes', platformAuth, requireAnyPlatformPermission('platform.finance.expense.submit', 'platform.finance.manage'), financeController.requestRecurringAmountChange);
router.post('/finance/recurring-amount-changes/:changeId/decision', platformAuth, sensitiveConfirmRateLimiter, requirePlatformPermission('platform.finance.manage'), financeController.decideRecurringAmountChange);

router.get('/finance/compensation', platformAuth, requirePlatformPermission('platform.finance.manage'), financeController.listStaffCompensation);
router.get('/finance/compensation/staff/:staffId', platformAuth, requirePlatformPermission('platform.finance.manage'), financeController.listStaffCompensation);
router.post('/finance/compensation/staff/:staffId', platformAuth, sensitiveConfirmRateLimiter, requirePlatformPermission('platform.finance.manage'), financeController.upsertStaffCompensation);

router.get('/finance/authorizations', platformAuth, requirePlatformPermission('platform.finance.manage'), financeController.listFinanceAuthorizations);
router.put('/finance/authorizations/staff/:staffId', platformAuth, sensitiveConfirmRateLimiter, requirePlatformPermission('platform.finance.manage'), financeController.upsertFinanceAuthorization);

router.get('/finance/income', platformAuth, requireAnyPlatformPermission('platform.finance.reconcile', 'platform.finance.manage'), financeController.listIncome);
router.post('/finance/income', platformAuth, sensitiveConfirmRateLimiter, requirePlatformPermission('platform.finance.manage'), financeController.recordManualIncome);
router.post('/finance/income/:incomeId/refund-adjustments', platformAuth, sensitiveConfirmRateLimiter, requirePlatformPermission('platform.finance.manage'), financeController.recordIncomeRefundAdjustment);
router.post('/finance/income/sync-subscriptions', platformAuth, requireAnyPlatformPermission('platform.finance.reconcile', 'platform.finance.manage'), financeController.syncSubscriptions);
router.get('/finance/reconciliation/discrepancies', platformAuth, requireAnyPlatformPermission('platform.finance.reconcile', 'platform.finance.manage'), financeController.listDiscrepancies);
router.post('/finance/reconciliation/discrepancies/:discrepancyId/propose', platformAuth, requireAnyPlatformPermission('platform.finance.reconcile', 'platform.finance.manage'), financeController.proposeDiscrepancyResolution);
router.post('/finance/reconciliation/discrepancies/:discrepancyId/decision', platformAuth, sensitiveConfirmRateLimiter, requirePlatformPermission('platform.finance.manage'), financeController.decideDiscrepancyResolution);

router.post('/finance/evidence', platformAuth, requireAnyPlatformPermission('platform.finance.expense.submit', 'platform.finance.payment.process', 'platform.finance.reconcile', 'platform.finance.manage'), financeController.uploadEvidence);
router.get('/finance/evidence/:evidenceId', platformAuth, requireAnyPlatformPermission('platform.finance.read', 'platform.finance.payment.process', 'platform.finance.reconcile', 'platform.finance.manage'), financeController.downloadEvidence);
router.get('/finance/export', platformAuth, requireAnyPlatformPermission('platform.finance.export', 'platform.finance.manage'), financeController.exportReport);

router.get('/finance/alerts', platformAuth, requirePlatformPermission('platform.finance.manage'), financeController.listRiskAlerts);
router.post('/finance/alerts/:alertId/acknowledge', platformAuth, requirePlatformPermission('platform.finance.manage'), financeController.acknowledgeAlert);
router.post('/finance/alerts/:alertId/resolve', platformAuth, sensitiveConfirmRateLimiter, requirePlatformPermission('platform.finance.manage'), financeController.resolveAlert);
router.put('/finance/alert-rules/:ruleKey', platformAuth, sensitiveConfirmRateLimiter, requirePlatformPermission('platform.finance.manage'), financeController.updateAlertRule);

module.exports = router;
