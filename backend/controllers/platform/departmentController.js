const db = require('../../db');
const departmentService = require('../../services/platform/departmentService');

function handleDeptError(res, error, tag, fallbackMessage) {
  if (error?.status && error.status < 500) {
    return res.status(error.status).json({
      message: error.message,
      ...(error.code ? { code: error.code } : {}),
      ...(error.blockers ? { blockers: error.blockers } : {}),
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

exports.listDepartments = async (req, res) => {
  try {
    const includeInactive = req.query.include_inactive !== 'false';
    return res.json(await departmentService.listDepartments(db.promise(), { includeInactive }));
  } catch (error) {
    return handleDeptError(res, error, 'platformDept.listDepartments', 'Unable to load departments.');
  }
};

exports.getDepartmentDetail = async (req, res) => {
  try {
    return res.json(await departmentService.getDepartmentDetail(db.promise(), req.params.departmentId));
  } catch (error) {
    return handleDeptError(res, error, 'platformDept.getDepartmentDetail', 'Unable to load department.');
  }
};

exports.getDepartmentHierarchy = async (req, res) => {
  try {
    return res.json(await departmentService.getDepartmentHierarchy(db.promise(), req.params.departmentId));
  } catch (error) {
    return handleDeptError(res, error, 'platformDept.getDepartmentHierarchy', 'Unable to load department hierarchy.');
  }
};

exports.getDepartmentHistory = async (req, res) => {
  try {
    return res.json(await departmentService.getDepartmentAssignmentHistory(db.promise(), req.params.departmentId));
  } catch (error) {
    return handleDeptError(res, error, 'platformDept.getDepartmentHistory', 'Unable to load assignment history.');
  }
};

exports.createDepartment = async (req, res) => {
  try {
    const data = await departmentService.createDepartment(db.promise(), {
      actorStaff: req.platformStaff,
      departmentCode: req.body?.department_code || req.body?.departmentCode,
      name: req.body?.name,
      description: req.body?.description,
      ipAddress: ipOf(req),
    });
    return res.status(201).json(data);
  } catch (error) {
    return handleDeptError(res, error, 'platformDept.createDepartment', 'Unable to create department.');
  }
};

exports.updateDepartment = async (req, res) => {
  try {
    const data = await departmentService.updateDepartment(db.promise(), {
      actorStaff: req.platformStaff,
      departmentId: req.params.departmentId,
      name: req.body?.name,
      description: req.body?.description,
      status: req.body?.status,
      ipAddress: ipOf(req),
    });
    return res.json(data);
  } catch (error) {
    return handleDeptError(res, error, 'platformDept.updateDepartment', 'Unable to update department.');
  }
};

exports.appointDepartmentManager = async (req, res) => {
  try {
    const data = await departmentService.appointDepartmentManager(db.promise(), {
      actorStaff: req.platformStaff,
      actorPassword: req.body?.actorPassword || req.body?.password,
      departmentId: req.params.departmentId,
      managerStaffId: req.body?.manager_staff_id ?? req.body?.managerStaffId ?? null,
      reason: req.body?.reason,
      ipAddress: ipOf(req),
    });
    return res.json(data);
  } catch (error) {
    return handleDeptError(res, error, 'platformDept.appointManager', 'Unable to update department manager.');
  }
};

exports.deactivateDepartment = async (req, res) => {
  try {
    const data = await departmentService.deactivateDepartment(db.promise(), {
      actorStaff: req.platformStaff,
      actorPassword: req.body?.actorPassword || req.body?.password,
      departmentId: req.params.departmentId,
      reason: req.body?.reason,
      ipAddress: ipOf(req),
    });
    return res.json(data);
  } catch (error) {
    return handleDeptError(res, error, 'platformDept.deactivateDepartment', 'Unable to deactivate department.');
  }
};

exports.listTeams = async (req, res) => {
  try {
    return res.json(await departmentService.listTeams(db.promise(), req.params.departmentId));
  } catch (error) {
    return handleDeptError(res, error, 'platformDept.listTeams', 'Unable to load teams.');
  }
};

exports.createTeam = async (req, res) => {
  try {
    const data = await departmentService.createTeam(db.promise(), {
      actorStaff: req.platformStaff,
      actorPassword: req.body?.actorPassword || req.body?.password,
      departmentId: req.params.departmentId,
      name: req.body?.name,
      description: req.body?.description,
      teamLeadStaffId: req.body?.team_lead_staff_id ?? req.body?.teamLeadStaffId ?? null,
      reason: req.body?.reason,
      ipAddress: ipOf(req),
    });
    return res.status(201).json(data);
  } catch (error) {
    return handleDeptError(res, error, 'platformDept.createTeam', 'Unable to create team.');
  }
};

exports.updateTeam = async (req, res) => {
  try {
    const data = await departmentService.updateTeam(db.promise(), {
      actorStaff: req.platformStaff,
      actorPassword: req.body?.actorPassword || req.body?.password,
      departmentId: req.params.departmentId,
      teamId: req.params.teamId,
      name: req.body?.name,
      description: req.body?.description,
      teamLeadStaffId:
        req.body && ('team_lead_staff_id' in req.body || 'teamLeadStaffId' in req.body)
          ? (req.body.team_lead_staff_id ?? req.body.teamLeadStaffId ?? null)
          : undefined,
      memberStaffIds: req.body?.member_staff_ids ?? req.body?.memberStaffIds,
      status: req.body?.status,
      reason: req.body?.reason,
      ipAddress: ipOf(req),
    });
    return res.json(data);
  } catch (error) {
    return handleDeptError(res, error, 'platformDept.updateTeam', 'Unable to update team.');
  }
};

exports.getDepartmentWorkload = async (req, res) => {
  try {
    return res.json(
      await departmentService.getDepartmentWorkload(db.promise(), {
        actorStaff: req.platformStaff,
        departmentId: req.params.departmentId,
      })
    );
  } catch (error) {
    return handleDeptError(res, error, 'platformDept.getWorkload', 'Unable to load department workload.');
  }
};

exports.listDepartmentTasks = async (req, res) => {
  try {
    return res.json(
      await departmentService.listDepartmentTasks(db.promise(), {
        actorStaff: req.platformStaff,
        departmentId: req.params.departmentId,
        teamId: req.query.team_id,
        status: req.query.status,
        assignedToStaffId: req.query.assigned_to_staff_id,
      })
    );
  } catch (error) {
    return handleDeptError(res, error, 'platformDept.listTasks', 'Unable to load department tasks.');
  }
};

exports.getTaskEvents = async (req, res) => {
  try {
    return res.json(
      await departmentService.getTaskEvents(db.promise(), {
        actorStaff: req.platformStaff,
        taskId: req.params.taskId,
      })
    );
  } catch (error) {
    return handleDeptError(res, error, 'platformDept.getTaskEvents', 'Unable to load task event history.');
  }
};

exports.createDepartmentTask = async (req, res) => {
  try {
    const data = await departmentService.createDepartmentTask(db.promise(), {
      actorStaff: req.platformStaff,
      departmentId: req.params.departmentId,
      teamId: req.body?.team_id ?? req.body?.teamId ?? null,
      title: req.body?.title,
      description: req.body?.description,
      category: req.body?.category,
      priority: req.body?.priority,
      weightPoints: req.body?.weight_points ?? req.body?.weightPoints,
      assignedToStaffId: req.body?.assigned_to_staff_id ?? req.body?.assignedToStaffId,
      dueAt: req.body?.due_at ?? req.body?.dueAt ?? null,
      ipAddress: ipOf(req),
    });
    return res.status(201).json(data);
  } catch (error) {
    return handleDeptError(res, error, 'platformDept.createTask', 'Unable to create task.');
  }
};

exports.updateTaskStatus = async (req, res) => {
  try {
    const data = await departmentService.updateTaskStatus(db.promise(), {
      actorStaff: req.platformStaff,
      taskId: req.params.taskId,
      status: req.body?.status,
      note: req.body?.note,
      ipAddress: ipOf(req),
    });
    return res.json(data);
  } catch (error) {
    return handleDeptError(res, error, 'platformDept.updateTaskStatus', 'Unable to update task status.');
  }
};

exports.reviewDepartmentTask = async (req, res) => {
  try {
    const data = await departmentService.reviewDepartmentTask(db.promise(), {
      actorStaff: req.platformStaff,
      taskId: req.params.taskId,
      decision: req.body?.decision,
      reviewNote: req.body?.review_note ?? req.body?.reviewNote,
      ipAddress: ipOf(req),
    });
    return res.json(data);
  } catch (error) {
    return handleDeptError(res, error, 'platformDept.reviewTask', 'Unable to review task.');
  }
};

exports.escalateDepartmentTask = async (req, res) => {
  try {
    const data = await departmentService.escalateDepartmentTask(db.promise(), {
      actorStaff: req.platformStaff,
      taskId: req.params.taskId,
      escalationReason: req.body?.escalation_reason ?? req.body?.escalationReason ?? req.body?.reason,
      ipAddress: ipOf(req),
    });
    return res.json(data);
  } catch (error) {
    return handleDeptError(res, error, 'platformDept.escalateTask', 'Unable to escalate task.');
  }
};

exports.listTransferRequests = async (req, res) => {
  try {
    return res.json(
      await departmentService.listTransferRequests(db.promise(), {
        actorStaff: req.platformStaff,
        status: req.query.status,
      })
    );
  } catch (error) {
    return handleDeptError(res, error, 'platformDept.listTransfers', 'Unable to load transfer requests.');
  }
};

exports.createTransferRequest = async (req, res) => {
  try {
    const data = await departmentService.createTransferRequest(db.promise(), {
      actorStaff: req.platformStaff,
      staffId: req.body?.staff_id ?? req.body?.staffId ?? null,
      toDepartmentId: req.body?.to_department_id ?? req.body?.toDepartmentId,
      toTeamId: req.body?.to_team_id ?? req.body?.toTeamId ?? null,
      requestReason: req.body?.request_reason ?? req.body?.requestReason ?? req.body?.reason,
      ipAddress: ipOf(req),
    });
    return res.status(201).json(data);
  } catch (error) {
    return handleDeptError(res, error, 'platformDept.createTransfer', 'Unable to create transfer request.');
  }
};

exports.recommendTransferRequest = async (req, res) => {
  try {
    const data = await departmentService.recommendTransferRequest(db.promise(), {
      actorStaff: req.platformStaff,
      departmentTransferId: req.params.departmentTransferId,
      decision: req.body?.decision,
      note: req.body?.note ?? req.body?.reason,
      ipAddress: ipOf(req),
    });
    return res.json(data);
  } catch (error) {
    return handleDeptError(res, error, 'platformDept.recommendTransfer', 'Unable to submit recommendation.');
  }
};

exports.waiveMissingManagerTransfer = async (req, res) => {
  try {
    const data = await departmentService.waiveMissingManagerTransfer(db.promise(), {
      actorStaff: req.platformStaff,
      actorPassword: req.body?.actorPassword || req.body?.password,
      departmentTransferId: req.params.departmentTransferId,
      reason: req.body?.reason,
      ipAddress: ipOf(req),
    });
    return res.json(data);
  } catch (error) {
    return handleDeptError(res, error, 'platformDept.waiveTransfer', 'Unable to waive manager recommendation.');
  }
};

exports.decideTransferRequest = async (req, res) => {
  try {
    const data = await departmentService.decideTransferRequest(db.promise(), {
      actorStaff: req.platformStaff,
      actorPassword: req.body?.actorPassword || req.body?.password,
      departmentTransferId: req.params.departmentTransferId,
      decision: req.body?.decision,
      note: req.body?.note ?? req.body?.reason,
      ipAddress: ipOf(req),
    });
    return res.json(data);
  } catch (error) {
    return handleDeptError(res, error, 'platformDept.decideTransfer', 'Unable to finalize transfer decision.');
  }
};

exports.cancelTransferRequest = async (req, res) => {
  try {
    const data = await departmentService.cancelTransferRequest(db.promise(), {
      actorStaff: req.platformStaff,
      departmentTransferId: req.params.departmentTransferId,
      reason: req.body?.reason,
      ipAddress: ipOf(req),
    });
    return res.json(data);
  } catch (error) {
    return handleDeptError(res, error, 'platformDept.cancelTransfer', 'Unable to cancel transfer request.');
  }
};
