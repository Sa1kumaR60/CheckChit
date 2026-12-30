const db = require('../../db');
const staffLifecycleService = require('../../services/platform/staffLifecycleService');

function ipOf(req) {
  return req.ip || req.headers['x-forwarded-for'] || null;
}

function handleError(res, error, tag, fallback) {
  if (error?.status) {
    return res.status(error.status).json({
      message: error.message,
      ...(error.code ? { code: error.code } : {}),
      ...(error.blockers ? { blockers: error.blockers } : {}),
    });
  }
  console.error(`[${tag}]`, error?.message || error);
  return res.status(500).json({ message: fallback });
}

exports.listSuspensions = async (req, res) => {
  try {
    const data = await staffLifecycleService.listSuspensions(db.promise(), {
      actorStaff: req.platformStaff,
      status: req.query.status,
    });
    return res.json(data);
  } catch (error) {
    return handleError(res, error, 'staffLifecycle.listSuspensions', 'Unable to load staff suspensions.');
  }
};

exports.createEmergencySuspension = async (req, res) => {
  try {
    const data = await staffLifecycleService.createEmergencySuspension(db.promise(), {
      actorStaff: req.platformStaff,
      targetStaffId: req.body?.staff_id,
      incidentCategory: req.body?.incident_category,
      justification: req.body?.justification,
      ipAddress: ipOf(req),
    });
    return res.status(201).json(data);
  } catch (error) {
    return handleError(res, error, 'staffLifecycle.createEmergencySuspension', 'Unable to execute emergency suspension.');
  }
};

exports.reviewEmergencySuspension = async (req, res) => {
  try {
    const data = await staffLifecycleService.reviewEmergencySuspension(db.promise(), {
      actorStaff: req.platformStaff,
      actorPassword: req.body?.actorPassword || req.body?.password,
      suspensionId: req.params.suspensionId,
      decision: req.body?.decision,
      note: req.body?.note,
      lastWorkingDate: req.body?.last_working_date,
      ipAddress: ipOf(req),
    });
    return res.json(data);
  } catch (error) {
    return handleError(res, error, 'staffLifecycle.reviewEmergencySuspension', 'Unable to review emergency suspension.');
  }
};

exports.listSeparations = async (req, res) => {
  try {
    const data = await staffLifecycleService.listSeparations(db.promise(), {
      actorStaff: req.platformStaff,
      status: req.query.status,
    });
    return res.json(data);
  } catch (error) {
    return handleError(res, error, 'staffLifecycle.listSeparations', 'Unable to load separation requests.');
  }
};

exports.submitResignation = async (req, res) => {
  try {
    const data = await staffLifecycleService.submitResignation(db.promise(), {
      actorStaff: req.platformStaff,
      reason: req.body?.reason,
      noticePeriodDays: req.body?.notice_period_days,
      requestedLastWorkingDate: req.body?.requested_last_working_date,
      ipAddress: ipOf(req),
    });
    return res.status(201).json(data);
  } catch (error) {
    return handleError(res, error, 'staffLifecycle.submitResignation', 'Unable to submit resignation.');
  }
};

exports.submitTerminationRecommendation = async (req, res) => {
  try {
    const data = await staffLifecycleService.submitTerminationRecommendation(db.promise(), {
      actorStaff: req.platformStaff,
      targetStaffId: req.body?.staff_id,
      reason: req.body?.reason,
      evidenceSummary: req.body?.evidence_summary,
      requestedLastWorkingDate: req.body?.requested_last_working_date,
      recommendImmediateSuspension: Boolean(req.body?.recommend_immediate_suspension),
      incidentCategory: req.body?.incident_category || 'TERMINATION_PENDING',
      ipAddress: ipOf(req),
    });
    return res.status(201).json(data);
  } catch (error) {
    return handleError(res, error, 'staffLifecycle.submitTerminationRecommendation', 'Unable to submit termination recommendation.');
  }
};

exports.withdrawSeparation = async (req, res) => {
  try {
    const data = await staffLifecycleService.withdrawSeparation(db.promise(), {
      actorStaff: req.platformStaff,
      separationId: req.params.separationId,
      reason: req.body?.reason,
      ipAddress: ipOf(req),
    });
    return res.json(data);
  } catch (error) {
    return handleError(res, error, 'staffLifecycle.withdrawSeparation', 'Unable to withdraw separation request.');
  }
};

exports.ownerDecideSeparation = async (req, res) => {
  try {
    const data = await staffLifecycleService.ownerDecideSeparation(db.promise(), {
      actorStaff: req.platformStaff,
      actorPassword: req.body?.actorPassword || req.body?.password,
      separationId: req.params.separationId,
      decision: req.body?.decision,
      note: req.body?.note,
      approvedLastWorkingDate: req.body?.approved_last_working_date,
      ipAddress: ipOf(req),
    });
    return res.json(data);
  } catch (error) {
    return handleError(res, error, 'staffLifecycle.ownerDecideSeparation', 'Unable to decide separation request.');
  }
};

exports.listExitChecklists = async (req, res) => {
  try {
    const data = await staffLifecycleService.listExitChecklists(db.promise(), {
      actorStaff: req.platformStaff,
      status: req.query.status,
    });
    return res.json(data);
  } catch (error) {
    return handleError(res, error, 'staffLifecycle.listExitChecklists', 'Unable to load exit checklists.');
  }
};

exports.updateExitItem = async (req, res) => {
  try {
    const data = await staffLifecycleService.updateExitItem(db.promise(), {
      actorStaff: req.platformStaff,
      exitId: req.params.exitId,
      itemId: req.params.itemId,
      status: req.body?.status,
      note: req.body?.note,
      ipAddress: ipOf(req),
    });
    return res.json(data);
  } catch (error) {
    return handleError(res, error, 'staffLifecycle.updateExitItem', 'Unable to update exit checklist item.');
  }
};

exports.closeExitChecklist = async (req, res) => {
  try {
    const data = await staffLifecycleService.closeExitChecklist(db.promise(), {
      actorStaff: req.platformStaff,
      actorPassword: req.body?.actorPassword || req.body?.password,
      exitId: req.params.exitId,
      closureNote: req.body?.closure_note,
      ipAddress: ipOf(req),
    });
    return res.json(data);
  } catch (error) {
    return handleError(res, error, 'staffLifecycle.closeExitChecklist', 'Unable to close employee exit.');
  }
};
