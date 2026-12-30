import platformClient from './platformClient';

// Auth & MFA
export const loginPlatform = (payload) => platformClient.post('/auth/login', payload);
export const mfaEnrollStart = (payload) => platformClient.post('/auth/mfa/enroll/start', payload);
export const mfaEnrollConfirm = (payload) => platformClient.post('/auth/mfa/enroll/confirm', payload);
export const mfaVerify = (payload) => platformClient.post('/auth/mfa/verify', payload);
export const mfaRecover = (payload) => platformClient.post('/auth/mfa/recovery', payload);
export const getMfaStatus = () => platformClient.get('/auth/mfa/status');
export const regenerateRecoveryCodes = (payload) => platformClient.post('/auth/mfa/recovery-codes/regenerate', payload);
export const disableMfa = (payload) => platformClient.post('/auth/mfa/disable', payload);
export const getMe = () => platformClient.get('/auth/me');
export const changeRequiredPassword = (payload) => platformClient.post('/auth/change-required-password', payload);
export const logoutPlatform = () => platformClient.post('/auth/logout');
export const logoutAllPlatform = () => platformClient.post('/auth/logout-all');
export const revokeStaffSessions = (staffId, payload) => platformClient.post(`/auth/sessions/revoke-staff/${staffId}`, payload);

// Overview & Analytics
export const getAnalyticsOverview = (params) => platformClient.get('/analytics/overview', { params });

// Users, Organizers & Chits (Non-Financial)
export const listUsers = (params) => platformClient.get('/users', { params });
export const exportUsersJson = (params) => platformClient.get('/users/export', { params: { ...params, format: 'json' } });
export const exportUsersCsv = (params) =>
  platformClient.get('/users/export', { params: { ...params, format: 'csv' }, responseType: 'blob' });
export const getUserSummary = (userId) => platformClient.get(`/users/${userId}/summary`);
export const revealUserContact = (userId, payload) => platformClient.post(`/users/${userId}/contact/reveal`, payload);
export const updateUserStatus = (userId, payload) => platformClient.post(`/users/${userId}/status`, payload);
export const listOrganizers = (params) => platformClient.get('/organizers', { params });
export const getOrganizerDetail = (userId) => platformClient.get(`/organizers/${userId}`);
export const listChits = (params) => platformClient.get('/chits', { params });
export const getChitDetail = (chitId) => platformClient.get(`/chits/${chitId}`);

// Staff & RBAC
export const getRolesPermissions = () => platformClient.get('/staff/roles-permissions');
export const listStaff = (params) => platformClient.get('/staff', { params });
export const getStaffDetail = (staffId) => platformClient.get(`/staff/${staffId}`);
export const createStaff = (payload) => platformClient.post('/staff', payload);
export const updateStaff = (staffId, payload) => platformClient.patch(`/staff/${staffId}`, payload);
export const updateStaffPermissions = (staffId, payload) => platformClient.put(`/staff/${staffId}/permissions`, payload);
export const authorizeStaffMfaEnrollment = (staffId, payload) =>
  platformClient.post(`/auth/mfa/staff/${staffId}/enrollment-token`, payload);
export const resetStaffMfa = (staffId, payload) => platformClient.post(`/auth/mfa/staff/${staffId}/reset`, payload);

// Support & Feedback
export const listSupportAssignees = () => platformClient.get('/support/staff-assignees');
export const listSupportTickets = (params) => platformClient.get('/support/tickets', { params });
export const getSupportTicketDetail = (ticketId) => platformClient.get(`/support/tickets/${ticketId}`);
export const replySupportTicket = (ticketId, payload) => platformClient.post(`/support/tickets/${ticketId}/reply`, payload);
export const assignSupportTicket = (ticketId, payload) => platformClient.patch(`/support/tickets/${ticketId}/assign`, payload);
export const updateSupportTicketStatus = (ticketId, payload) =>
  platformClient.patch(`/support/tickets/${ticketId}/status`, payload);
export const listTicketInternalNotes = (ticketId) => platformClient.get(`/support/tickets/${ticketId}/internal-notes`);
export const addTicketInternalNote = (ticketId, payload) =>
  platformClient.post(`/support/tickets/${ticketId}/internal-notes`, payload);

export const listFeedback = (params) => platformClient.get('/feedback', { params });
export const createFeedback = (payload) => platformClient.post('/feedback', payload);
export const updateFeedback = (feedbackId, payload) => platformClient.patch(`/feedback/${feedbackId}`, payload);

// Communications, Templates, Campaigns & Workflows
export const getChannelReadiness = () => platformClient.get('/comms/channels');
export const listTemplates = (params) => platformClient.get('/comms/templates', { params });
export const createTemplate = (payload) => platformClient.post('/comms/templates', payload);
export const listOutreachLogs = (params) => platformClient.get('/comms/outreach-logs', { params });
export const sendIndividualMessage = (userId, payload) => platformClient.post(`/comms/users/${userId}/message`, payload);
export const listCallLogs = (params) => platformClient.get('/comms/call-logs', { params });
export const createCallLog = (userId, payload) => platformClient.post(`/comms/users/${userId}/call-logs`, payload);
export const listCampaigns = (params) => platformClient.get('/comms/campaigns', { params });
export const createCampaign = (payload) => platformClient.post('/comms/campaigns', payload);
export const estimateCampaign = (campaignId) => platformClient.post(`/comms/campaigns/${campaignId}/estimate`);
export const submitCampaign = (campaignId) => platformClient.post(`/comms/campaigns/${campaignId}/submit`);
export const approveCampaign = (campaignId, payload) => platformClient.post(`/comms/campaigns/${campaignId}/approve`, payload);
export const rejectCampaign = (campaignId, payload) => platformClient.post(`/comms/campaigns/${campaignId}/reject`, payload);
export const cancelCampaign = (campaignId) => platformClient.post(`/comms/campaigns/${campaignId}/cancel`);
export const dispatchCampaign = (campaignId) => platformClient.post(`/comms/campaigns/${campaignId}/dispatch`);
export const listCampaignRecipients = (campaignId, params) =>
  platformClient.get(`/comms/campaigns/${campaignId}/recipients`, { params });
export const reconcileCampaignLookup = (campaignId) =>
  platformClient.post(`/comms/campaigns/${campaignId}/reconcile-lookup`);
export const resolveCampaignRecipient = (campaignId, userId, payload) =>
  platformClient.post(`/comms/campaigns/${campaignId}/recipients/${userId}/resolve`, payload);
export const listWorkflows = () => platformClient.get('/comms/workflows');
export const createWorkflow = (payload) => platformClient.post('/comms/workflows', payload);
export const toggleWorkflow = (ruleId, payload) => platformClient.patch(`/comms/workflows/${ruleId}/toggle`, payload);

// Audit Logs
export const listAuditLogs = (params) => platformClient.get('/audit-logs', { params });

// Departments, Teams, Tasks & Transfers
export const listDepartments = (params) => platformClient.get('/departments', { params });
export const getDepartmentDetail = (departmentId) => platformClient.get(`/departments/${departmentId}`);
export const getDepartmentHierarchy = (departmentId) => platformClient.get(`/departments/${departmentId}/hierarchy`);
export const getDepartmentHistory = (departmentId) => platformClient.get(`/departments/${departmentId}/history`);
export const createDepartment = (payload) => platformClient.post('/departments', payload);
export const updateDepartment = (departmentId, payload) => platformClient.patch(`/departments/${departmentId}`, payload);
export const appointDepartmentManager = (departmentId, payload) =>
  platformClient.put(`/departments/${departmentId}/manager`, payload);
export const deactivateDepartment = (departmentId, payload) =>
  platformClient.post(`/departments/${departmentId}/deactivate`, payload);

export const listDepartmentTeams = (departmentId) => platformClient.get(`/departments/${departmentId}/teams`);
export const createDepartmentTeam = (departmentId, payload) => platformClient.post(`/departments/${departmentId}/teams`, payload);
export const updateDepartmentTeam = (departmentId, teamId, payload) =>
  platformClient.patch(`/departments/${departmentId}/teams/${teamId}`, payload);

export const getDepartmentWorkload = (departmentId) => platformClient.get(`/departments/${departmentId}/workload`);
export const listDepartmentTasks = (departmentId, params) => platformClient.get(`/departments/${departmentId}/tasks`, { params });
export const getDepartmentTaskEvents = (taskId) => platformClient.get(`/departments/tasks/${taskId}/events`);
export const createDepartmentTask = (departmentId, payload) => platformClient.post(`/departments/${departmentId}/tasks`, payload);
export const updateDepartmentTaskStatus = (taskId, payload) => platformClient.patch(`/departments/tasks/${taskId}/status`, payload);
export const reviewDepartmentTask = (taskId, payload) => platformClient.post(`/departments/tasks/${taskId}/review`, payload);
export const escalateDepartmentTask = (taskId, payload) => platformClient.post(`/departments/tasks/${taskId}/escalate`, payload);

export const listTransferRequests = (params) => platformClient.get('/departments/transfers', { params });
export const createTransferRequest = (payload) => platformClient.post('/departments/transfers', payload);
export const recommendTransferRequest = (departmentTransferId, payload) =>
  platformClient.post(`/departments/transfers/${departmentTransferId}/recommend`, payload);
export const waiveTransferManager = (departmentTransferId, payload) =>
  platformClient.post(`/departments/transfers/${departmentTransferId}/waive-manager`, payload);
export const decideTransferRequest = (departmentTransferId, payload) =>
  platformClient.post(`/departments/transfers/${departmentTransferId}/decide`, payload);
export const cancelTransferRequest = (departmentTransferId, payload) =>
  platformClient.post(`/departments/transfers/${departmentTransferId}/cancel`, payload);

// Phase 2: Recruitment, Invitations & Staff Lifecycle
export const verifyInvitation = (payload) => platformClient.post('/auth/invitation/verify', payload);
export const acceptInvitation = (payload) => platformClient.post('/auth/invitation/accept', payload);

export const listHiringRequests = (params) => platformClient.get('/recruitment/hiring-requests', { params });
export const getHiringRequestDetail = (requestId) => platformClient.get(`/recruitment/hiring-requests/${requestId}`);
export const createHiringRequest = (payload) => platformClient.post('/recruitment/hiring-requests', payload);
export const reviseHiringRequest = (requestId, payload) => platformClient.patch(`/recruitment/hiring-requests/${requestId}`, payload);
export const ownerDecideHiringRequest = (requestId, payload) =>
  platformClient.post(`/recruitment/hiring-requests/${requestId}/owner-decision`, payload);

export const listCandidates = (params) => platformClient.get('/recruitment/candidates', { params });
export const getCandidateDetail = (candidateId) => platformClient.get(`/recruitment/candidates/${candidateId}`);
export const createCandidate = (requestId, payload) =>
  platformClient.post(`/recruitment/hiring-requests/${requestId}/candidates`, payload);
export const updateCandidateStage = (candidateId, payload) =>
  platformClient.patch(`/recruitment/candidates/${candidateId}/stage`, payload);
export const addCandidateInterview = (candidateId, payload) =>
  platformClient.post(`/recruitment/candidates/${candidateId}/interviews`, payload);
export const submitCandidateForApproval = (candidateId, payload) =>
  platformClient.post(`/recruitment/candidates/${candidateId}/submit-for-approval`, payload);
export const ownerDecideCandidate = (candidateId, payload) =>
  platformClient.post(`/recruitment/candidates/${candidateId}/owner-decision`, payload);
export const setCandidateLegalHold = (candidateId, payload) =>
  platformClient.post(`/recruitment/candidates/${candidateId}/legal-hold`, payload);

export const listInvitations = (params) => platformClient.get('/recruitment/invitations', { params });
export const issueCandidateInvitation = (candidateId, payload) =>
  platformClient.post(`/recruitment/candidates/${candidateId}/invite`, payload);
export const revokeCandidateInvitation = (invitationId, payload) =>
  platformClient.post(`/recruitment/invitations/${invitationId}/revoke`, payload);
export const cancelPendingMfaHire = (staffId, payload) =>
  platformClient.post(`/recruitment/pending-mfa/${staffId}/cancel`, payload);
export const runCandidateRetentionAnonymization = (payload) =>
  platformClient.post('/recruitment/retention/anonymize', payload);

export const listSuspensions = (params) => platformClient.get('/staff-lifecycle/suspensions', { params });
export const createEmergencySuspension = (payload) => platformClient.post('/staff-lifecycle/suspensions', payload);
export const reviewEmergencySuspension = (suspensionId, payload) =>
  platformClient.post(`/staff-lifecycle/suspensions/${suspensionId}/owner-review`, payload);

export const listSeparations = (params) => platformClient.get('/staff-lifecycle/separations', { params });
export const submitResignation = (payload) => platformClient.post('/staff-lifecycle/resignations', payload);
export const submitTerminationRecommendation = (payload) => platformClient.post('/staff-lifecycle/terminations', payload);
export const withdrawSeparation = (separationId, payload) =>
  platformClient.post(`/staff-lifecycle/separations/${separationId}/withdraw`, payload);
export const ownerDecideSeparation = (separationId, payload) =>
  platformClient.post(`/staff-lifecycle/separations/${separationId}/owner-decision`, payload);

export const listExitChecklists = (params) => platformClient.get('/staff-lifecycle/exits', { params });
export const updateExitItem = (exitId, itemId, payload) =>
  platformClient.patch(`/staff-lifecycle/exits/${exitId}/items/${itemId}`, payload);
export const closeExitChecklist = (exitId, payload) => platformClient.post(`/staff-lifecycle/exits/${exitId}/close`, payload);

// Phase 3: Attendance, Leave & Employee Work-Time Management
export const getMyAttendance = (params) => platformClient.get('/attendance/me', { params });
export const checkInAttendance = () => platformClient.post('/attendance/check-in');
export const startAttendanceBreak = (payload) => platformClient.post('/attendance/break/start', payload);
export const endAttendanceBreak = () => platformClient.post('/attendance/break/end');
export const checkOutAttendance = () => platformClient.post('/attendance/check-out');
export const listTeamAttendance = (params) => platformClient.get('/attendance/team', { params });
export const correctAttendanceRecord = (attendanceId, payload) =>
  platformClient.post(`/attendance/${attendanceId}/correct`, payload);
export const getMonthlyAttendanceReport = (params) => platformClient.get('/attendance/reports/monthly', { params });
export const listDepartmentSchedules = () => platformClient.get('/attendance/schedules/departments');
export const upsertDepartmentSchedule = (departmentId, payload) =>
  platformClient.put(`/attendance/schedules/departments/${departmentId}`, payload);
export const listStaffSchedules = (params) => platformClient.get('/attendance/schedules/staff', { params });
export const upsertStaffSchedule = (staffId, payload) =>
  platformClient.put(`/attendance/schedules/staff/${staffId}`, payload);

export const getMyLeave = (params) => platformClient.get('/leave/me', { params });
export const applyLeaveRequest = (payload) => platformClient.post('/leave/requests', payload);
export const cancelLeaveRequest = (leaveRequestId, payload) =>
  platformClient.post(`/leave/requests/${leaveRequestId}/cancel`, payload);
export const listTeamLeave = (params) => platformClient.get('/leave/team', { params });
export const decideLeaveRequest = (leaveRequestId, payload) =>
  platformClient.post(`/leave/requests/${leaveRequestId}/decision`, payload);
export const listHolidays = (params) => platformClient.get('/leave/holidays', { params });
export const createHoliday = (payload) => platformClient.post('/leave/holidays', payload);
export const deleteHoliday = (holidayId) => platformClient.delete(`/leave/holidays/${holidayId}`);
export const listLeaveTypes = () => platformClient.get('/leave/types');
export const updateLeaveType = (code, payload) => platformClient.put(`/leave/types/${code}`, payload);
export const getMonthlyLeaveReport = (params) => platformClient.get('/leave/reports/monthly', { params });

export const getMyWorkTime = () => platformClient.get('/work-time/me');
export const startWorkSession = (payload) => platformClient.post('/work-time/sessions/start', payload);
export const pauseWorkSession = (sessionId) => platformClient.post(`/work-time/sessions/${sessionId}/pause`);
export const resumeWorkSession = (sessionId) => platformClient.post(`/work-time/sessions/${sessionId}/resume`);
export const stopWorkSession = (sessionId) => platformClient.post(`/work-time/sessions/${sessionId}/stop`);
export const ingestWorkActivityEvents = (sessionId, payload) =>
  platformClient.post(`/work-time/sessions/${sessionId}/events`, payload);
export const recordManualWorkTime = (payload) => platformClient.post('/work-time/manual', payload);
export const acknowledgeManualWorkTime = (sessionId, payload) =>
  platformClient.post(`/work-time/manual/${sessionId}/ack`, payload);
export const createWorkSessionDispute = (sessionId, payload) =>
  platformClient.post(`/work-time/sessions/${sessionId}/dispute`, payload);
export const listWorkSessionDisputes = () => platformClient.get('/work-time/disputes');
export const reviewWorkSessionDispute = (disputeId, payload) =>
  platformClient.post(`/work-time/disputes/${disputeId}/review`, payload);
export const getWorkTimeSummaryReport = (params) => platformClient.get('/work-time/reports/summary', { params });
export const updateWorkPolicy = (payload) => platformClient.put('/work-time/policy', payload);
export const listApprovedWorkApps = () => platformClient.get('/work-time/apps');
export const updateApprovedWorkApp = (appKey, payload) => platformClient.put(`/work-time/apps/${appKey}`, payload);
export const pairCompanionDevice = (payload) => platformClient.post('/work-time/companion/pair', payload);
export const revokeCompanionDevice = (deviceId, payload) =>
  platformClient.post(`/work-time/companion/devices/${deviceId}/revoke`, payload);
export const runWorkActivityRetention = (payload) => platformClient.post('/work-time/retention/run', payload);

// Phase 4: Company Finance, Budgets & Financial Approvals
export const getFinanceOverview = (params) => platformClient.get('/finance/overview', { params });
export const listFinanceBudgets = (params) => platformClient.get('/finance/budgets', { params });
export const createFinanceBudgetDirect = (payload) => platformClient.post('/finance/budgets', payload);
export const listBudgetRequests = () => platformClient.get('/finance/budget-requests');
export const submitBudgetRequest = (payload) => platformClient.post('/finance/budget-requests', payload);
export const reviseBudgetRequest = (id, payload) => platformClient.patch(`/finance/budget-requests/${id}`, payload);
export const decideBudgetRequest = (id, payload) => platformClient.post(`/finance/budget-requests/${id}/decision`, payload);

export const listFinanceExpenses = (params) => platformClient.get('/finance/expenses', { params });
export const submitFinanceExpense = (payload) => platformClient.post('/finance/expenses', payload);
export const decideFinanceExpense = (id, payload) => platformClient.post(`/finance/expenses/${id}/decision`, payload);
export const cancelFinanceExpense = (id, payload) => platformClient.post(`/finance/expenses/${id}/cancel`, payload);
export const assignExpensePayment = (id, payload) => platformClient.post(`/finance/expenses/${id}/assign-payment`, payload);
export const processExpensePayment = (id, payload) => platformClient.post(`/finance/expenses/${id}/payments`, payload);
export const requestPaymentCorrection = (paymentId, payload) => platformClient.post(`/finance/payments/${paymentId}/corrections`, payload);
export const decidePaymentCorrection = (correctionId, payload) => platformClient.post(`/finance/payment-corrections/${correctionId}/decision`, payload);
export const initiateExpenseReversal = (expenseId, payload) => platformClient.post(`/finance/expenses/${expenseId}/reversals`, payload);
export const decideExpenseReversal = (reversalId, payload) => platformClient.post(`/finance/reversals/${reversalId}/decision`, payload);

export const listFinanceVendors = () => platformClient.get('/finance/vendors');
export const createFinanceVendor = (payload) => platformClient.post('/finance/vendors', payload);
export const createVendorCredit = (payload) => platformClient.post('/finance/vendor-credits', payload);
export const utilizeVendorCredit = (creditId, payload) => platformClient.post(`/finance/vendor-credits/${creditId}/utilize`, payload);

export const createRecurringTemplate = (payload) => platformClient.post('/finance/recurring-templates', payload);
export const generateRecurringExpenses = (payload) => platformClient.post('/finance/recurring-templates/generate', payload);
export const requestRecurringAmountChange = (templateId, payload) => platformClient.post(`/finance/recurring-templates/${templateId}/amount-changes`, payload);
export const decideRecurringAmountChange = (changeId, payload) => platformClient.post(`/finance/recurring-amount-changes/${changeId}/decision`, payload);

export const listStaffCompensation = (staffId) =>
  platformClient.get(staffId ? `/finance/compensation/staff/${staffId}` : '/finance/compensation');
export const upsertStaffCompensation = (staffId, payload) => platformClient.post(`/finance/compensation/staff/${staffId}`, payload);

export const listFinanceAuthorizations = () => platformClient.get('/finance/authorizations');
export const upsertFinanceAuthorization = (staffId, payload) => platformClient.put(`/finance/authorizations/staff/${staffId}`, payload);

export const listCompanyIncome = (params) => platformClient.get('/finance/income', { params });
export const recordManualIncome = (payload) => platformClient.post('/finance/income', payload);
export const recordIncomeRefundAdjustment = (incomeId, payload) => platformClient.post(`/finance/income/${incomeId}/refund-adjustments`, payload);
export const syncSubscriptionIncome = () => platformClient.post('/finance/income/sync-subscriptions');
export const listIncomeDiscrepancies = () => platformClient.get('/finance/reconciliation/discrepancies');
export const proposeDiscrepancyResolution = (id, payload) => platformClient.post(`/finance/reconciliation/discrepancies/${id}/propose`, payload);
export const decideDiscrepancyResolution = (id, payload) => platformClient.post(`/finance/reconciliation/discrepancies/${id}/decision`, payload);

export const listFinanceAlerts = (params) => platformClient.get('/finance/alerts', { params });
export const acknowledgeFinanceAlert = (id, payload) => platformClient.post(`/finance/alerts/${id}/acknowledge`, payload);
export const resolveFinanceAlert = (id, payload) => platformClient.post(`/finance/alerts/${id}/resolve`, payload);
export const updateFinanceAlertRule = (ruleKey, payload) => platformClient.put(`/finance/alert-rules/${ruleKey}`, payload);
export const exportFinanceReport = (params) => platformClient.get('/finance/export', { params, responseType: 'blob' });
