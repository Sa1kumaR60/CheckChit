const db = require('../../db');
const directoryService = require('../../services/platform/directoryService');
const staffManagementService = require('../../services/platform/staffManagementService');
const platformSupportService = require('../../services/platform/platformSupportService');
const commsService = require('../../services/platform/commsService');
const analyticsService = require('../../services/platform/analyticsService');
const { assertNoFinancialFields } = require('../../services/platform/financialIsolation');

function handleOpsError(res, error, tag, fallbackMessage) {
  if (error?.status && error.status < 500) {
    return res.status(error.status).json({
      message: error.message,
      ...(error.code ? { code: error.code } : {}),
    });
  }
  if (error?.status === 503) {
    return res.status(503).json({ message: 'Platform service temporarily unavailable.' });
  }
  console.error(`[${tag}]`, error?.code || error?.message || error);
  return res.status(500).json({ message: fallbackMessage });
}

function ipOf(req) {
  return req.ip || req.socket?.remoteAddress || null;
}

exports.getAnalyticsOverview = async (req, res) => {
  try {
    const data = await analyticsService.getPlatformAnalyticsOverview(db.promise(), {
      days: req.query.days,
      staffPermissions: req.platformStaff.permissions,
    });
    return res.json(data);
  } catch (error) {
    return handleOpsError(res, error, 'platformOps.getAnalyticsOverview', 'Unable to load platform analytics.');
  }
};

exports.listOrganizers = async (req, res) => {
  try {
    const data = await directoryService.listOrganizers(db.promise(), {
      q: req.query.q,
      accountStatus: req.query.account_status,
      verificationStatus: req.query.verification_status,
      limit: req.query.limit,
      offset: req.query.offset,
      staffPermissions: req.platformStaff.permissions,
    });
    return res.json(data);
  } catch (error) {
    return handleOpsError(res, error, 'platformOps.listOrganizers', 'Unable to load organizers.');
  }
};

exports.getOrganizerDetail = async (req, res) => {
  try {
    const data = await directoryService.getOrganizerDetail(db.promise(), {
      userId: req.params.userId,
      staffPermissions: req.platformStaff.permissions,
    });
    return res.json(data);
  } catch (error) {
    return handleOpsError(res, error, 'platformOps.getOrganizerDetail', 'Unable to load organizer profile.');
  }
};

exports.listChits = async (req, res) => {
  try {
    const data = await directoryService.listNonFinancialChits(db.promise(), {
      q: req.query.q,
      status: req.query.status,
      type: req.query.type,
      chitFormat: req.query.chit_format,
      limit: req.query.limit,
      offset: req.query.offset,
    });
    return res.json(data);
  } catch (error) {
    return handleOpsError(res, error, 'platformOps.listChits', 'Unable to load chit groups.');
  }
};

exports.getChitDetail = async (req, res) => {
  try {
    const data = await directoryService.getChitNonFinancialParticipants(db.promise(), {
      chitId: req.params.chitId,
      staffPermissions: req.platformStaff.permissions,
    });
    return res.json(data);
  } catch (error) {
    return handleOpsError(res, error, 'platformOps.getChitDetail', 'Unable to load chit group participation.');
  }
};

exports.updateUserStatus = async (req, res) => {
  try {
    const data = await directoryService.updateUserAccountStatus(db.promise(), {
      userId: req.params.userId,
      nextStatus: req.body?.account_status || req.body?.status,
      reason: req.body?.reason,
      actorStaff: req.platformStaff,
      ipAddress: ipOf(req),
    });
    return res.json(data);
  } catch (error) {
    return handleOpsError(res, error, 'platformOps.updateUserStatus', 'Unable to update user account status.');
  }
};

exports.listRolesPermissions = async (_req, res) => {
  try {
    const data = await staffManagementService.listRolesAndPermissions(db.promise());
    return res.json(data);
  } catch (error) {
    return handleOpsError(res, error, 'platformOps.listRolesPermissions', 'Unable to load roles and permissions.');
  }
};

exports.listStaff = async (req, res) => {
  try {
    const data = await staffManagementService.listStaff(db.promise(), {
      roleKey: req.query.role_key,
      status: req.query.status,
      q: req.query.q,
    });
    return res.json(data);
  } catch (error) {
    return handleOpsError(res, error, 'platformOps.listStaff', 'Unable to load platform staff.');
  }
};

exports.getStaffDetail = async (req, res) => {
  try {
    const data = await staffManagementService.getStaffDetail(db.promise(), req.params.staffId);
    return res.json(data);
  } catch (error) {
    return handleOpsError(res, error, 'platformOps.getStaffDetail', 'Unable to load staff profile.');
  }
};

exports.createStaff = async (req, res) => {
  try {
    const data = await staffManagementService.createStaffMember(db.promise(), {
      actorStaff: req.platformStaff,
      actorPassword: req.body?.actorPassword || req.body?.password,
      name: req.body?.name,
      email: req.body?.email,
      phone: req.body?.phone,
      roleKey: req.body?.role_key || req.body?.roleKey,
      departmentId: req.body?.department_id ?? req.body?.departmentId,
      teamId: req.body?.team_id ?? req.body?.teamId ?? null,
      employmentType: req.body?.employment_type || req.body?.employmentType,
      exceptionJustification: req.body?.exception_justification || req.body?.exceptionJustification,
      initialPassword: req.body?.initialPassword,
      ipAddress: ipOf(req),
    });
    return res.status(201).json(data);
  } catch (error) {
    return handleOpsError(res, error, 'platformOps.createStaff', 'Unable to create platform staff member.');
  }
};

exports.updateStaff = async (req, res) => {
  try {
    const data = await staffManagementService.updateStaffMember(db.promise(), {
      actorStaff: req.platformStaff,
      targetStaffId: req.params.staffId,
      roleKey: req.body?.role_key || req.body?.roleKey,
      status: req.body?.status,
      reason: req.body?.reason,
      ipAddress: ipOf(req),
    });
    return res.json(data);
  } catch (error) {
    return handleOpsError(res, error, 'platformOps.updateStaff', 'Unable to update platform staff member.');
  }
};

exports.setStaffPermissions = async (req, res) => {
  try {
    const data = await staffManagementService.setStaffPermissionOverrides(db.promise(), {
      actorStaff: req.platformStaff,
      targetStaffId: req.params.staffId,
      actorPassword: req.body?.password,
      reason: req.body?.reason,
      overrides: req.body?.overrides,
      ipAddress: ipOf(req),
    });
    return res.json(data);
  } catch (error) {
    return handleOpsError(res, error, 'platformOps.setStaffPermissions', 'Unable to update staff permissions.');
  }
};

exports.listSupportAssignees = async (_req, res) => {
  try {
    const [rows] = await db.promise().query(
      `SELECT DISTINCT s.staff_id, s.name, r.role_key
       FROM platform_staff s
       JOIN platform_roles r ON r.role_id = s.role_id
       WHERE s.status = 'ACTIVE'
         AND r.role_key IN ('PLATFORM_OWNER', 'SUPPORT_LEAD', 'SUPPORT_AGENT')
       ORDER BY s.name ASC`
    );
    return res.json(assertNoFinancialFields({ assignees: rows }));
  } catch (error) {
    return handleOpsError(res, error, 'platformOps.listSupportAssignees', 'Unable to load support assignees.');
  }
};

exports.listTickets = async (req, res) => {
  try {
    const data = await platformSupportService.listPlatformTickets(db.promise(), {
      status: req.query.status,
      priority: req.query.priority,
      assignedStaffId: req.query.assigned_staff_id,
      unassigned: req.query.unassigned,
      q: req.query.q,
      limit: req.query.limit,
      offset: req.query.offset,
      staffPermissions: req.platformStaff.permissions,
    });
    return res.json(data);
  } catch (error) {
    return handleOpsError(res, error, 'platformOps.listTickets', 'Unable to load support tickets.');
  }
};

exports.getTicketDetail = async (req, res) => {
  try {
    const data = await platformSupportService.getPlatformTicketDetail(db.promise(), {
      ticketId: req.params.ticketId,
      staffPermissions: req.platformStaff.permissions,
    });
    return res.json(data);
  } catch (error) {
    return handleOpsError(res, error, 'platformOps.getTicketDetail', 'Unable to load support ticket.');
  }
};

exports.replyTicket = async (req, res) => {
  try {
    const data = await platformSupportService.replyPlatformTicket(db.promise(), {
      ticketId: req.params.ticketId,
      staff: req.platformStaff,
      message: req.body?.message,
      newStatus: req.body?.status,
      ipAddress: ipOf(req),
    });
    return res.json(data);
  } catch (error) {
    return handleOpsError(res, error, 'platformOps.replyTicket', 'Unable to reply to support ticket.');
  }
};

exports.assignTicket = async (req, res) => {
  try {
    const data = await platformSupportService.assignPlatformTicket(db.promise(), {
      ticketId: req.params.ticketId,
      staff: req.platformStaff,
      assignedStaffId: req.body?.assigned_staff_id,
      reason: req.body?.reason,
      ipAddress: ipOf(req),
    });
    return res.json(data);
  } catch (error) {
    return handleOpsError(res, error, 'platformOps.assignTicket', 'Unable to assign support ticket.');
  }
};

exports.updateTicketStatus = async (req, res) => {
  try {
    const data = await platformSupportService.updatePlatformTicketStatus(db.promise(), {
      ticketId: req.params.ticketId,
      staff: req.platformStaff,
      newStatus: req.body?.status,
      reason: req.body?.reason,
      ipAddress: ipOf(req),
    });
    return res.json(data);
  } catch (error) {
    return handleOpsError(res, error, 'platformOps.updateTicketStatus', 'Unable to update ticket status.');
  }
};

exports.listFeedback = async (req, res) => {
  try {
    const data = await platformSupportService.listFeedback(db.promise(), {
      status: req.query.status,
      category: req.query.category,
      sentiment: req.query.sentiment,
      q: req.query.q,
      limit: req.query.limit,
      offset: req.query.offset,
      staffPermissions: req.platformStaff.permissions,
    });
    return res.json(data);
  } catch (error) {
    return handleOpsError(res, error, 'platformOps.listFeedback', 'Unable to load feedback.');
  }
};

exports.createFeedback = async (req, res) => {
  try {
    const data = await platformSupportService.createFeedbackEntry(db.promise(), {
      actorStaff: req.platformStaff,
      userId: req.body?.user_id,
      category: req.body?.category,
      rating: req.body?.rating,
      sentiment: req.body?.sentiment,
      summary: req.body?.summary,
      details: req.body?.details,
      sourceChannel: req.body?.source_channel,
      ipAddress: ipOf(req),
    });
    return res.status(201).json(data);
  } catch (error) {
    return handleOpsError(res, error, 'platformOps.createFeedback', 'Unable to save feedback.');
  }
};

exports.updateFeedback = async (req, res) => {
  try {
    const data = await platformSupportService.updateFeedbackEntry(db.promise(), {
      actorStaff: req.platformStaff,
      feedbackId: req.params.feedbackId,
      status: req.body?.status,
      assignedStaffId: req.body?.assigned_staff_id,
      category: req.body?.category,
      resolutionNote: req.body?.resolution_note,
      ipAddress: ipOf(req),
    });
    return res.json(data);
  } catch (error) {
    return handleOpsError(res, error, 'platformOps.updateFeedback', 'Unable to update feedback.');
  }
};

exports.getChannelsStatus = (_req, res) => {
  return res.json({ channels: commsService.getChannelAdaptersStatus() });
};

exports.listTemplates = async (req, res) => {
  try {
    const data = await commsService.listTemplates(db.promise(), { channel: req.query.channel });
    return res.json(data);
  } catch (error) {
    return handleOpsError(res, error, 'platformOps.listTemplates', 'Unable to load templates.');
  }
};

exports.createTemplate = async (req, res) => {
  try {
    const data = await commsService.createTemplate(db.promise(), {
      actorStaff: req.platformStaff,
      templateKey: req.body?.template_key,
      channel: req.body?.channel,
      name: req.body?.name,
      subject: req.body?.subject,
      bodyTemplate: req.body?.body_template,
      ipAddress: ipOf(req),
    });
    return res.status(201).json(data);
  } catch (error) {
    return handleOpsError(res, error, 'platformOps.createTemplate', 'Unable to create template.');
  }
};

exports.listOutreachLogs = async (req, res) => {
  try {
    const data = await commsService.listOutreachLogs(db.promise(), {
      userId: req.query.user_id,
      channel: req.query.channel,
      limit: req.query.limit,
      offset: req.query.offset,
    });
    return res.json(data);
  } catch (error) {
    return handleOpsError(res, error, 'platformOps.listOutreachLogs', 'Unable to load outreach history.');
  }
};

exports.sendIndividualMessage = async (req, res) => {
  try {
    const data = await commsService.sendIndividualOutreach(db.promise(), {
      actorStaff: req.platformStaff,
      userId: req.params.userId,
      channel: req.body?.channel,
      templateId: req.body?.template_id,
      subject: req.body?.subject,
      message: req.body?.message,
      reason: req.body?.reason,
      ipAddress: ipOf(req),
    });
    return res.status(201).json(data);
  } catch (error) {
    return handleOpsError(res, error, 'platformOps.sendIndividualMessage', 'Unable to send outreach message.');
  }
};

exports.listCallLogs = async (req, res) => {
  try {
    const data = await commsService.listCallLogs(db.promise(), {
      userId: req.query.user_id,
      limit: req.query.limit,
      offset: req.query.offset,
      staffPermissions: req.platformStaff.permissions,
    });
    return res.json(data);
  } catch (error) {
    return handleOpsError(res, error, 'platformOps.listCallLogs', 'Unable to load call logs.');
  }
};

exports.createCallLog = async (req, res) => {
  try {
    const data = await commsService.createCallLog(db.promise(), {
      actorStaff: req.platformStaff,
      userId: req.params.userId,
      direction: req.body?.direction,
      outcome: req.body?.outcome,
      durationSeconds: req.body?.duration_seconds,
      reason: req.body?.reason,
      notes: req.body?.notes,
      ipAddress: ipOf(req),
    });
    return res.status(201).json(data);
  } catch (error) {
    return handleOpsError(res, error, 'platformOps.createCallLog', 'Unable to record call log.');
  }
};

exports.listCampaigns = async (req, res) => {
  try {
    const data = await commsService.listCampaigns(db.promise(), {
      status: req.query.status,
      limit: req.query.limit,
      offset: req.query.offset,
    });
    return res.json(data);
  } catch (error) {
    return handleOpsError(res, error, 'platformOps.listCampaigns', 'Unable to load campaigns.');
  }
};

exports.createCampaign = async (req, res) => {
  try {
    const data = await commsService.createCampaign(db.promise(), {
      actorStaff: req.platformStaff,
      title: req.body?.title,
      channel: req.body?.channel,
      templateId: req.body?.template_id,
      subject: req.body?.subject,
      bodyText: req.body?.body_text,
      audienceFilter: req.body?.audience_filter || {},
      ipAddress: ipOf(req),
    });
    return res.status(201).json(data);
  } catch (error) {
    return handleOpsError(res, error, 'platformOps.createCampaign', 'Unable to create campaign.');
  }
};

exports.estimateCampaign = async (req, res) => {
  try {
    const data = await commsService.estimateCampaignAudience(db.promise(), req.params.campaignId);
    return res.json(data);
  } catch (error) {
    return handleOpsError(res, error, 'platformOps.estimateCampaign', 'Unable to estimate campaign audience.');
  }
};

exports.submitCampaign = async (req, res) => {
  try {
    const data = await commsService.submitCampaign(db.promise(), {
      actorStaff: req.platformStaff,
      campaignId: req.params.campaignId,
      ipAddress: ipOf(req),
    });
    return res.json(data);
  } catch (error) {
    return handleOpsError(res, error, 'platformOps.submitCampaign', 'Unable to submit campaign.');
  }
};

exports.approveCampaign = async (req, res) => {
  try {
    const data = await commsService.approveCampaign(db.promise(), {
      actorStaff: req.platformStaff,
      campaignId: req.params.campaignId,
      scheduledAt: req.body?.scheduled_at,
      ipAddress: ipOf(req),
    });
    return res.json(data);
  } catch (error) {
    return handleOpsError(res, error, 'platformOps.approveCampaign', 'Unable to approve campaign.');
  }
};

exports.rejectCampaign = async (req, res) => {
  try {
    const data = await commsService.rejectCampaign(db.promise(), {
      actorStaff: req.platformStaff,
      campaignId: req.params.campaignId,
      reason: req.body?.reason,
      ipAddress: ipOf(req),
    });
    return res.json(data);
  } catch (error) {
    return handleOpsError(res, error, 'platformOps.rejectCampaign', 'Unable to reject campaign.');
  }
};

exports.cancelCampaign = async (req, res) => {
  try {
    const data = await commsService.cancelCampaign(db.promise(), {
      actorStaff: req.platformStaff,
      campaignId: req.params.campaignId,
      ipAddress: ipOf(req),
    });
    return res.json(data);
  } catch (error) {
    return handleOpsError(res, error, 'platformOps.cancelCampaign', 'Unable to cancel campaign.');
  }
};

exports.dispatchCampaign = async (req, res) => {
  try {
    const data = await commsService.dispatchCampaign(db.promise(), {
      actorStaff: req.platformStaff,
      campaignId: req.params.campaignId,
      ipAddress: ipOf(req),
    });
    return res.json(data);
  } catch (error) {
    return handleOpsError(res, error, 'platformOps.dispatchCampaign', 'Unable to dispatch campaign.');
  }
};

exports.listCampaignRecipients = async (req, res) => {
  try {
    const data = await commsService.getCampaignRecipients(db.promise(), {
      campaignId: req.params.campaignId,
      filter: req.query.filter,
      staffPermissions: req.platformStaff.permissions,
    });
    return res.json(data);
  } catch (error) {
    return handleOpsError(res, error, 'platformOps.listCampaignRecipients', 'Unable to load campaign recipients.');
  }
};

exports.reconcileCampaignLookup = async (req, res) => {
  try {
    const data = await commsService.reconcileCampaignViaProvider(db.promise(), {
      actorStaff: req.platformStaff,
      campaignId: req.params.campaignId,
      ipAddress: ipOf(req),
    });
    return res.json(data);
  } catch (error) {
    return handleOpsError(res, error, 'platformOps.reconcileCampaignLookup', 'Unable to reconcile campaign deliveries.');
  }
};

exports.resolveCampaignRecipient = async (req, res) => {
  try {
    const data = await commsService.resolveCampaignRecipientManually(db.promise(), {
      actorStaff: req.platformStaff,
      campaignId: req.params.campaignId,
      userId: req.params.userId,
      resolutionStatus: req.body?.resolution_status,
      providerReference: req.body?.provider_reference,
      reason: req.body?.reason,
      ipAddress: ipOf(req),
    });
    return res.json(data);
  } catch (error) {
    return handleOpsError(res, error, 'platformOps.resolveCampaignRecipient', 'Unable to resolve recipient status.');
  }
};

exports.listWorkflows = async (_req, res) => {
  try {
    const data = await commsService.listAutomationRules(db.promise());
    return res.json(data);
  } catch (error) {
    return handleOpsError(res, error, 'platformOps.listWorkflows', 'Unable to load workflow rules.');
  }
};

exports.createWorkflow = async (req, res) => {
  try {
    const data = await commsService.createAutomationRule(db.promise(), {
      actorStaff: req.platformStaff,
      name: req.body?.name,
      eventKey: req.body?.event_key,
      channel: req.body?.channel,
      templateId: req.body?.template_id,
      delayMinutes: req.body?.delay_minutes,
      ipAddress: ipOf(req),
    });
    return res.status(201).json(data);
  } catch (error) {
    return handleOpsError(res, error, 'platformOps.createWorkflow', 'Unable to create workflow rule.');
  }
};

exports.toggleWorkflow = async (req, res) => {
  try {
    const isEnabled = Boolean(req.body?.is_enabled);
    if (
      isEnabled &&
      req.platformStaff.role_key !== 'PLATFORM_OWNER' &&
      !(req.platformStaff.permissions || []).includes('platform.campaigns.approve')
    ) {
      return res.status(403).json({
        message: 'Four-eyes control requires Platform Owner or approver permission to enable automated rules.',
      });
    }
    const data = await commsService.toggleAutomationRule(db.promise(), {
      actorStaff: req.platformStaff,
      ruleId: req.params.ruleId,
      isEnabled,
      ipAddress: ipOf(req),
    });
    return res.json(data);
  } catch (error) {
    return handleOpsError(res, error, 'platformOps.toggleWorkflow', 'Unable to update workflow rule.');
  }
};
