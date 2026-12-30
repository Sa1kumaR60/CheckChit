const db = require('../../db');
const recruitmentService = require('../../services/platform/recruitmentService');

function ipOf(req) {
  return req.ip || req.headers['x-forwarded-for'] || null;
}

function handleError(res, error, tag, fallback) {
  if (error?.status) {
    return res.status(error.status).json({
      message: error.message,
      ...(error.code ? { code: error.code } : {}),
      ...(error.previous_staff_id ? { previous_staff_id: error.previous_staff_id } : {}),
    });
  }
  console.error(`[${tag}]`, error?.message || error);
  return res.status(500).json({ message: fallback });
}

function setNoStoreNoReferrer(res) {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
  res.setHeader('Pragma', 'no-cache');
  res.setHeader('Referrer-Policy', 'no-referrer');
}

exports.listHiringRequests = async (req, res) => {
  try {
    const data = await recruitmentService.listHiringRequests(db.promise(), {
      actorStaff: req.platformStaff,
      departmentId: req.query.department_id,
      status: req.query.status,
    });
    return res.json(data);
  } catch (error) {
    return handleError(res, error, 'recruitment.listHiringRequests', 'Unable to load hiring requests.');
  }
};

exports.getHiringRequestDetail = async (req, res) => {
  try {
    const data = await recruitmentService.getHiringRequestDetail(db.promise(), {
      actorStaff: req.platformStaff,
      requestId: req.params.requestId,
    });
    return res.json(data);
  } catch (error) {
    return handleError(res, error, 'recruitment.getHiringRequestDetail', 'Unable to load hiring request detail.');
  }
};

exports.createHiringRequest = async (req, res) => {
  try {
    const data = await recruitmentService.createHiringRequest(db.promise(), {
      actorStaff: req.platformStaff,
      payload: req.body || {},
      ipAddress: ipOf(req),
    });
    return res.status(201).json(data);
  } catch (error) {
    return handleError(res, error, 'recruitment.createHiringRequest', 'Unable to create hiring request.');
  }
};

exports.reviseHiringRequest = async (req, res) => {
  try {
    const data = await recruitmentService.reviseHiringRequest(db.promise(), {
      actorStaff: req.platformStaff,
      requestId: req.params.requestId,
      payload: req.body || {},
      ipAddress: ipOf(req),
    });
    return res.json(data);
  } catch (error) {
    return handleError(res, error, 'recruitment.reviseHiringRequest', 'Unable to revise hiring request.');
  }
};

exports.ownerDecideHiringRequest = async (req, res) => {
  try {
    const data = await recruitmentService.ownerDecideHiringRequest(db.promise(), {
      actorStaff: req.platformStaff,
      actorPassword: req.body?.actorPassword || req.body?.password,
      requestId: req.params.requestId,
      decision: req.body?.decision,
      note: req.body?.note,
      modifications: req.body?.modifications || null,
      ipAddress: ipOf(req),
    });
    return res.json(data);
  } catch (error) {
    return handleError(res, error, 'recruitment.ownerDecideHiringRequest', 'Unable to decide hiring request.');
  }
};

exports.listCandidates = async (req, res) => {
  try {
    const data = await recruitmentService.listCandidates(db.promise(), {
      actorStaff: req.platformStaff,
      hiringRequestId: req.query.hiring_request_id,
      departmentId: req.query.department_id,
      stage: req.query.stage,
    });
    return res.json(data);
  } catch (error) {
    return handleError(res, error, 'recruitment.listCandidates', 'Unable to load candidates.');
  }
};

exports.getCandidateDetail = async (req, res) => {
  try {
    const data = await recruitmentService.getCandidateDetail(db.promise(), {
      actorStaff: req.platformStaff,
      candidateId: req.params.candidateId,
    });
    return res.json(data);
  } catch (error) {
    return handleError(res, error, 'recruitment.getCandidateDetail', 'Unable to load candidate detail.');
  }
};

exports.createCandidate = async (req, res) => {
  try {
    const data = await recruitmentService.createCandidate(db.promise(), {
      actorStaff: req.platformStaff,
      hiringRequestId: req.params.requestId,
      payload: req.body || {},
      ipAddress: ipOf(req),
    });
    return res.status(201).json(data);
  } catch (error) {
    return handleError(res, error, 'recruitment.createCandidate', 'Unable to add candidate.');
  }
};

exports.updateCandidateStage = async (req, res) => {
  try {
    const data = await recruitmentService.updateCandidateStage(db.promise(), {
      actorStaff: req.platformStaff,
      candidateId: req.params.candidateId,
      stage: req.body?.stage,
      note: req.body?.note,
      ipAddress: ipOf(req),
    });
    return res.json(data);
  } catch (error) {
    return handleError(res, error, 'recruitment.updateCandidateStage', 'Unable to update candidate stage.');
  }
};

exports.addCandidateInterview = async (req, res) => {
  try {
    const data = await recruitmentService.addCandidateInterview(db.promise(), {
      actorStaff: req.platformStaff,
      candidateId: req.params.candidateId,
      roundName: req.body?.round_name,
      rating: req.body?.rating,
      recommendation: req.body?.recommendation,
      feedbackNotes: req.body?.feedback_notes,
      ipAddress: ipOf(req),
    });
    return res.status(201).json(data);
  } catch (error) {
    return handleError(res, error, 'recruitment.addCandidateInterview', 'Unable to record candidate interview.');
  }
};

exports.submitCandidateForOwnerApproval = async (req, res) => {
  try {
    const data = await recruitmentService.submitCandidateForOwnerApproval(db.promise(), {
      actorStaff: req.platformStaff,
      candidateId: req.params.candidateId,
      proposedSalaryInr: req.body?.proposed_salary_inr,
      proposedCompensationBasis: req.body?.proposed_compensation_basis,
      proposedEmploymentType: req.body?.proposed_employment_type,
      proposedJoiningDate: req.body?.proposed_joining_date,
      note: req.body?.note,
      ipAddress: ipOf(req),
    });
    return res.json(data);
  } catch (error) {
    return handleError(res, error, 'recruitment.submitCandidateForOwnerApproval', 'Unable to submit candidate for Owner approval.');
  }
};

exports.ownerDecideCandidate = async (req, res) => {
  try {
    const data = await recruitmentService.ownerDecideCandidate(db.promise(), {
      actorStaff: req.platformStaff,
      actorPassword: req.body?.actorPassword || req.body?.password,
      candidateId: req.params.candidateId,
      decision: req.body?.decision,
      approvedSalaryInr: req.body?.approved_salary_inr,
      approvedCompensationBasis: req.body?.approved_compensation_basis,
      approvedRoleKey: req.body?.approved_role_key,
      approvedEmploymentType: req.body?.approved_employment_type,
      approvedJoiningDate: req.body?.approved_joining_date,
      note: req.body?.note,
      ipAddress: ipOf(req),
    });
    return res.json(data);
  } catch (error) {
    return handleError(res, error, 'recruitment.ownerDecideCandidate', 'Unable to decide candidate approval.');
  }
};

exports.listInvitations = async (req, res) => {
  try {
    const data = await recruitmentService.listInvitations(db.promise(), {
      actorStaff: req.platformStaff,
      departmentId: req.query.department_id,
      status: req.query.status,
    });
    return res.json(data);
  } catch (error) {
    return handleError(res, error, 'recruitment.listInvitations', 'Unable to load invitations.');
  }
};

exports.issueCandidateInvitation = async (req, res) => {
  setNoStoreNoReferrer(res);
  try {
    const data = await recruitmentService.issueCandidateInvitation(db.promise(), {
      actorStaff: req.platformStaff,
      candidateId: req.params.candidateId,
      expiresHours: req.body?.expires_hours,
      teamId: req.body?.team_id,
      ipAddress: ipOf(req),
    });
    return res.status(201).json(data);
  } catch (error) {
    return handleError(res, error, 'recruitment.issueCandidateInvitation', 'Unable to issue employee invitation.');
  }
};

exports.revokeCandidateInvitation = async (req, res) => {
  try {
    const data = await recruitmentService.revokeCandidateInvitation(db.promise(), {
      actorStaff: req.platformStaff,
      invitationId: req.params.invitationId,
      reason: req.body?.reason,
      cancelPreActivation: Boolean(req.body?.cancel_pre_activation),
      ipAddress: ipOf(req),
    });
    return res.json(data);
  } catch (error) {
    return handleError(res, error, 'recruitment.revokeCandidateInvitation', 'Unable to revoke invitation.');
  }
};

exports.verifyInvitationToken = async (req, res) => {
  setNoStoreNoReferrer(res);
  try {
    const data = await recruitmentService.verifyInvitationToken(db.promise(), {
      token: req.body?.token,
    });
    return res.json(data);
  } catch (error) {
    return handleError(res, error, 'recruitment.verifyInvitationToken', 'Unable to verify invitation token.');
  }
};

exports.acceptInvitationToken = async (req, res) => {
  setNoStoreNoReferrer(res);
  try {
    const data = await recruitmentService.acceptInvitationToken(db.promise(), {
      token: req.body?.token,
      password: req.body?.password,
      phone: req.body?.phone,
      ipAddress: ipOf(req),
    });
    return res.status(201).json(data);
  } catch (error) {
    return handleError(res, error, 'recruitment.acceptInvitationToken', 'Unable to accept invitation.');
  }
};

exports.cancelPendingMfaHire = async (req, res) => {
  try {
    const data = await recruitmentService.cancelPendingMfaHire(db.promise(), {
      actorStaff: req.platformStaff,
      actorPassword: req.body?.actorPassword || req.body?.password,
      staffId: req.params.staffId,
      reason: req.body?.reason,
      ipAddress: ipOf(req),
    });
    return res.json(data);
  } catch (error) {
    return handleError(res, error, 'recruitment.cancelPendingMfaHire', 'Unable to cancel pending MFA hire.');
  }
};

exports.setCandidateLegalHold = async (req, res) => {
  try {
    const data = await recruitmentService.setCandidateLegalHold(db.promise(), {
      actorStaff: req.platformStaff,
      candidateId: req.params.candidateId,
      legalHold: req.body?.legal_hold,
      reason: req.body?.reason,
      ipAddress: ipOf(req),
    });
    return res.json(data);
  } catch (error) {
    return handleError(res, error, 'recruitment.setCandidateLegalHold', 'Unable to update legal hold.');
  }
};

exports.runCandidateRetentionAnonymization = async (req, res) => {
  try {
    const data = await recruitmentService.runCandidateRetentionAnonymization(db.promise(), {
      actorStaff: req.platformStaff,
      retentionDaysOverride: req.body?.retention_days_override,
      ipAddress: ipOf(req),
    });
    return res.json(data);
  } catch (error) {
    return handleError(res, error, 'recruitment.runCandidateRetentionAnonymization', 'Unable to run candidate PII retention cleanup.');
  }
};
