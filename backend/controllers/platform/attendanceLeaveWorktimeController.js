const db = require('../../db');
const attendanceService = require('../../services/platform/attendanceService');
const leaveService = require('../../services/platform/leaveService');
const workTimeService = require('../../services/platform/workTimeService');

function sendError(res, error, fallbackMsg) {
  const status = Number(error?.status) || 500;
  if (status >= 500) {
    console.error('[platform.phase3]', error?.code || error?.message);
    return res.status(500).json({ message: fallbackMsg || 'Internal server error.' });
  }
  return res.status(status).json({ message: error.message, ...(error.code ? { code: error.code } : {}) });
}

exports.getMyAttendance = async (req, res) => {
  try {
    const data = await attendanceService.getMyAttendance(db.promise(), req.platformStaff, {
      limit: req.query?.limit,
    });
    return res.json(data);
  } catch (err) {
    return sendError(res, err, 'Failed to load attendance.');
  }
};

exports.checkIn = async (req, res) => {
  try {
    const record = await attendanceService.checkIn(db.promise(), {
      actorStaff: req.platformStaff,
      ipAddress: req.ip || null,
      userAgent: req.headers['user-agent'] || null,
    });
    return res.status(201).json({ record });
  } catch (err) {
    return sendError(res, err, 'Failed to check in.');
  }
};

exports.startBreak = async (req, res) => {
  try {
    const brk = await attendanceService.startBreak(db.promise(), {
      actorStaff: req.platformStaff,
      breakType: req.body?.break_type,
      note: req.body?.note,
      ipAddress: req.ip || null,
    });
    return res.status(201).json({ break: brk });
  } catch (err) {
    return sendError(res, err, 'Failed to start break.');
  }
};

exports.endBreak = async (req, res) => {
  try {
    const result = await attendanceService.endBreak(db.promise(), {
      actorStaff: req.platformStaff,
      ipAddress: req.ip || null,
    });
    return res.json(result);
  } catch (err) {
    return sendError(res, err, 'Failed to end break.');
  }
};

exports.checkOut = async (req, res) => {
  try {
    const record = await attendanceService.checkOut(db.promise(), {
      actorStaff: req.platformStaff,
      ipAddress: req.ip || null,
      userAgent: req.headers['user-agent'] || null,
    });
    return res.json({ record });
  } catch (err) {
    return sendError(res, err, 'Failed to check out.');
  }
};

exports.listTeamAttendance = async (req, res) => {
  try {
    const data = await attendanceService.listTeamAttendance(db.promise(), {
      actorStaff: req.platformStaff,
      permissions: req.platformPermissions,
      departmentId: req.query?.department_id || null,
      fromDate: req.query?.from_date || null,
      toDate: req.query?.to_date || null,
    });
    return res.json(data);
  } catch (err) {
    return sendError(res, err, 'Failed to load team attendance.');
  }
};

exports.correctAttendance = async (req, res) => {
  try {
    const record = await attendanceService.correctAttendance(db.promise(), {
      actorStaff: req.platformStaff,
      permissions: req.platformPermissions,
      attendanceId: req.params.attendanceId,
      checkInAt: req.body?.check_in_at,
      checkOutAt: req.body?.check_out_at,
      paidBreakSeconds: req.body?.paid_break_seconds,
      unpaidBreakSeconds: req.body?.unpaid_break_seconds,
      reason: req.body?.reason,
      ipAddress: req.ip || null,
    });
    return res.json({ record });
  } catch (err) {
    return sendError(res, err, 'Failed to correct attendance.');
  }
};

exports.getMonthlyAttendanceReport = async (req, res) => {
  try {
    const data = await attendanceService.getMonthlyAttendanceReport(db.promise(), {
      actorStaff: req.platformStaff,
      permissions: req.platformPermissions,
      year: req.query?.year,
      month: req.query?.month,
      departmentId: req.query?.department_id || null,
    });
    return res.json(data);
  } catch (err) {
    return sendError(res, err, 'Failed to load monthly attendance report.');
  }
};

exports.listDepartmentSchedules = async (req, res) => {
  try {
    const schedules = await attendanceService.listDepartmentSchedules(db.promise(), {
      actorStaff: req.platformStaff,
      permissions: req.platformPermissions,
    });
    return res.json({ schedules });
  } catch (err) {
    return sendError(res, err, 'Failed to load department schedules.');
  }
};

exports.upsertDepartmentSchedule = async (req, res) => {
  try {
    const schedule = await attendanceService.upsertDepartmentSchedule(db.promise(), {
      actorStaff: req.platformStaff,
      departmentId: req.params.departmentId,
      payload: req.body || {},
      ipAddress: req.ip || null,
    });
    return res.json({ schedule });
  } catch (err) {
    return sendError(res, err, 'Failed to update department schedule.');
  }
};

exports.listStaffSchedules = async (req, res) => {
  try {
    const schedules = await attendanceService.listStaffSchedules(db.promise(), {
      staffId: req.query?.staff_id || null,
    });
    return res.json({ schedules });
  } catch (err) {
    return sendError(res, err, 'Failed to load employee schedules.');
  }
};

exports.upsertStaffSchedule = async (req, res) => {
  try {
    const schedule = await attendanceService.upsertStaffSchedule(db.promise(), {
      actorStaff: req.platformStaff,
      staffId: req.params.staffId,
      payload: req.body || {},
      ipAddress: req.ip || null,
    });
    return res.status(201).json({ schedule });
  } catch (err) {
    return sendError(res, err, 'Failed to create employee schedule override.');
  }
};

exports.getMyLeave = async (req, res) => {
  try {
    const data = await leaveService.getMyLeave(db.promise(), req.platformStaff, {
      year: req.query?.year || null,
    });
    return res.json(data);
  } catch (err) {
    return sendError(res, err, 'Failed to load leave.');
  }
};

exports.applyLeave = async (req, res) => {
  try {
    const request = await leaveService.applyLeave(db.promise(), {
      actorStaff: req.platformStaff,
      leaveTypeId: req.body?.leave_type_id,
      leaveTypeCode: req.body?.leave_type_code,
      startDate: req.body?.start_date,
      endDate: req.body?.end_date,
      isHalfDay: req.body?.is_half_day,
      halfDaySlot: req.body?.half_day_slot,
      reason: req.body?.reason,
      ipAddress: req.ip || null,
    });
    return res.status(201).json({ request });
  } catch (err) {
    return sendError(res, err, 'Failed to submit leave request.');
  }
};

exports.cancelLeave = async (req, res) => {
  try {
    const request = await leaveService.cancelLeave(db.promise(), {
      actorStaff: req.platformStaff,
      leaveRequestId: req.params.leaveRequestId,
      reason: req.body?.reason,
      ipAddress: req.ip || null,
    });
    return res.json({ request });
  } catch (err) {
    return sendError(res, err, 'Failed to cancel leave request.');
  }
};

exports.listTeamLeave = async (req, res) => {
  try {
    const data = await leaveService.listTeamLeave(db.promise(), {
      actorStaff: req.platformStaff,
      permissions: req.platformPermissions,
      status: req.query?.status || null,
      departmentId: req.query?.department_id || null,
    });
    return res.json(data);
  } catch (err) {
    return sendError(res, err, 'Failed to load team leave.');
  }
};

exports.decideLeave = async (req, res) => {
  try {
    const request = await leaveService.decideLeave(db.promise(), {
      actorStaff: req.platformStaff,
      permissions: req.platformPermissions,
      leaveRequestId: req.params.leaveRequestId,
      decision: req.body?.decision,
      reviewNote: req.body?.review_note,
      ipAddress: req.ip || null,
    });
    return res.json({ request });
  } catch (err) {
    return sendError(res, err, 'Failed to decide leave request.');
  }
};

exports.listHolidays = async (req, res) => {
  try {
    const holidays = await leaveService.listHolidays(db.promise(), { year: req.query?.year || null });
    return res.json({ holidays });
  } catch (err) {
    return sendError(res, err, 'Failed to load holidays.');
  }
};

exports.createHoliday = async (req, res) => {
  try {
    const holiday = await leaveService.createHoliday(db.promise(), {
      actorStaff: req.platformStaff,
      holidayDate: req.body?.holiday_date,
      name: req.body?.name,
      holidayType: req.body?.holiday_type,
      isOptional: req.body?.is_optional,
      ipAddress: req.ip || null,
    });
    return res.status(201).json({ holiday });
  } catch (err) {
    return sendError(res, err, 'Failed to create holiday.');
  }
};

exports.deleteHoliday = async (req, res) => {
  try {
    const result = await leaveService.deleteHoliday(db.promise(), {
      actorStaff: req.platformStaff,
      holidayId: req.params.holidayId,
      ipAddress: req.ip || null,
    });
    return res.json(result);
  } catch (err) {
    return sendError(res, err, 'Failed to delete holiday.');
  }
};

exports.listLeaveTypes = async (_req, res) => {
  try {
    const leaveTypes = await leaveService.listLeaveTypes(db.promise());
    return res.json({ leaveTypes });
  } catch (err) {
    return sendError(res, err, 'Failed to load leave types.');
  }
};

exports.updateLeaveType = async (req, res) => {
  try {
    const leaveType = await leaveService.updateLeaveType(db.promise(), {
      actorStaff: req.platformStaff,
      code: req.params.code,
      payload: req.body || {},
      ipAddress: req.ip || null,
    });
    return res.json({ leaveType });
  } catch (err) {
    return sendError(res, err, 'Failed to update leave type.');
  }
};

exports.getMonthlyLeaveReport = async (req, res) => {
  try {
    const data = await leaveService.getMonthlyLeaveReport(db.promise(), {
      actorStaff: req.platformStaff,
      permissions: req.platformPermissions,
      year: req.query?.year,
      month: req.query?.month,
      departmentId: req.query?.department_id || null,
    });
    return res.json(data);
  } catch (err) {
    return sendError(res, err, 'Failed to load monthly leave report.');
  }
};

exports.getMyWorkTime = async (req, res) => {
  try {
    const data = await workTimeService.getMyWorkTime(db.promise(), req.platformStaff);
    return res.json(data);
  } catch (err) {
    return sendError(res, err, 'Failed to load work time.');
  }
};

exports.startWorkSession = async (req, res) => {
  try {
    const session = await workTimeService.startWorkSession(db.promise(), {
      actorStaff: req.platformStaff,
      taskId: req.body?.task_id,
      workCategory: req.body?.work_category,
      workSummary: req.body?.work_summary,
      ipAddress: req.ip || null,
    });
    return res.status(201).json({ session });
  } catch (err) {
    return sendError(res, err, 'Failed to start work session.');
  }
};

exports.pauseWorkSession = async (req, res) => {
  try {
    const session = await workTimeService.transitionSessionState(db.promise(), {
      actorStaff: req.platformStaff,
      sessionId: req.params.sessionId,
      action: 'PAUSE',
      ipAddress: req.ip || null,
    });
    return res.json({ session });
  } catch (err) {
    return sendError(res, err, 'Failed to pause work session.');
  }
};

exports.resumeWorkSession = async (req, res) => {
  try {
    const session = await workTimeService.transitionSessionState(db.promise(), {
      actorStaff: req.platformStaff,
      sessionId: req.params.sessionId,
      action: 'RESUME',
      ipAddress: req.ip || null,
    });
    return res.json({ session });
  } catch (err) {
    return sendError(res, err, 'Failed to resume work session.');
  }
};

exports.stopWorkSession = async (req, res) => {
  try {
    const session = await workTimeService.transitionSessionState(db.promise(), {
      actorStaff: req.platformStaff,
      sessionId: req.params.sessionId,
      action: 'STOP',
      ipAddress: req.ip || null,
    });
    return res.json({ session });
  } catch (err) {
    return sendError(res, err, 'Failed to stop work session.');
  }
};

exports.ingestActivityEvents = async (req, res) => {
  try {
    const result = await workTimeService.ingestActivityEvents(db.promise(), {
      actorStaff: req.platformStaff,
      sessionId: req.params.sessionId,
      events: req.body?.events,
    });
    return res.json(result);
  } catch (err) {
    return sendError(res, err, 'Failed to record activity events.');
  }
};

exports.recordManualWorkTime = async (req, res) => {
  try {
    const session = await workTimeService.recordManualWorkTime(db.promise(), {
      actorStaff: req.platformStaff,
      taskId: req.body?.task_id,
      workCategory: req.body?.work_category,
      durationMinutes: req.body?.duration_minutes,
      workSummary: req.body?.work_summary,
      ipAddress: req.ip || null,
    });
    return res.status(201).json({ session });
  } catch (err) {
    return sendError(res, err, 'Failed to record manual work time.');
  }
};

exports.acknowledgeManualWorkTime = async (req, res) => {
  try {
    const session = await workTimeService.acknowledgeManualWorkTime(db.promise(), {
      actorStaff: req.platformStaff,
      permissions: req.platformPermissions,
      sessionId: req.params.sessionId,
      decision: req.body?.decision,
      note: req.body?.note,
      ipAddress: req.ip || null,
    });
    return res.json({ session });
  } catch (err) {
    return sendError(res, err, 'Failed to acknowledge manual work time.');
  }
};

exports.createSessionDispute = async (req, res) => {
  try {
    const dispute = await workTimeService.createSessionDispute(db.promise(), {
      actorStaff: req.platformStaff,
      sessionId: req.params.sessionId,
      disputeType: req.body?.dispute_type,
      description: req.body?.description,
      requestedAdjustmentSeconds: req.body?.requested_adjustment_seconds,
      ipAddress: req.ip || null,
    });
    return res.status(201).json({ dispute });
  } catch (err) {
    return sendError(res, err, 'Failed to submit inaccuracy dispute.');
  }
};

exports.listDisputes = async (req, res) => {
  try {
    const disputes = await workTimeService.listDisputes(db.promise(), {
      actorStaff: req.platformStaff,
      permissions: req.platformPermissions,
    });
    return res.json({ disputes });
  } catch (err) {
    return sendError(res, err, 'Failed to load disputes.');
  }
};

exports.reviewDispute = async (req, res) => {
  try {
    const dispute = await workTimeService.reviewDispute(db.promise(), {
      actorStaff: req.platformStaff,
      permissions: req.platformPermissions,
      disputeId: req.params.disputeId,
      decision: req.body?.decision,
      reviewNote: req.body?.review_note,
      ipAddress: req.ip || null,
    });
    return res.json({ dispute });
  } catch (err) {
    return sendError(res, err, 'Failed to review dispute.');
  }
};

exports.getWorkTimeSummaryReport = async (req, res) => {
  try {
    const data = await workTimeService.getWorkTimeSummaryReport(db.promise(), {
      actorStaff: req.platformStaff,
      permissions: req.platformPermissions,
      fromDate: req.query?.from_date || null,
      toDate: req.query?.to_date || null,
      departmentId: req.query?.department_id || null,
    });
    return res.json(data);
  } catch (err) {
    return sendError(res, err, 'Failed to load work-time summary.');
  }
};

exports.updateWorkPolicy = async (req, res) => {
  try {
    const policy = await workTimeService.updateWorkPolicy(db.promise(), {
      actorStaff: req.platformStaff,
      payload: req.body || {},
      ipAddress: req.ip || null,
    });
    return res.json({ policy });
  } catch (err) {
    return sendError(res, err, 'Failed to update work-time policy.');
  }
};

exports.listApprovedApps = async (_req, res) => {
  try {
    const apps = await workTimeService.listApprovedApps(db.promise());
    return res.json({ apps });
  } catch (err) {
    return sendError(res, err, 'Failed to load approved apps.');
  }
};

exports.updateApprovedApp = async (req, res) => {
  try {
    const app = await workTimeService.updateApprovedApp(db.promise(), {
      actorStaff: req.platformStaff,
      appKey: req.params.appKey,
      isEnabled: req.body?.is_enabled,
      ipAddress: req.ip || null,
    });
    return res.json({ app });
  } catch (err) {
    return sendError(res, err, 'Failed to update approved app.');
  }
};

exports.pairCompanionDevice = async (req, res) => {
  try {
    const result = await workTimeService.pairCompanionDevice(db.promise(), {
      actorStaff: req.platformStaff,
      deviceName: req.body?.device_name,
      osPlatform: req.body?.os_platform,
      ownershipType: req.body?.ownership_type,
      consentAccepted: req.body?.consent_accepted,
      consentVersion: req.body?.consent_version,
      ipAddress: req.ip || null,
    });
    return res.status(201).json(result);
  } catch (err) {
    return sendError(res, err, 'Failed to pair companion device.');
  }
};

exports.revokeCompanionDevice = async (req, res) => {
  try {
    const result = await workTimeService.revokeCompanionDevice(db.promise(), {
      actorStaff: req.platformStaff,
      permissions: req.platformPermissions,
      deviceId: req.params.deviceId,
      reason: req.body?.reason,
      ipAddress: req.ip || null,
    });
    return res.json(result);
  } catch (err) {
    return sendError(res, err, 'Failed to revoke companion device.');
  }
};

exports.runActivityRetention = async (req, res) => {
  try {
    const result = await workTimeService.runActivityRetentionProcedure(db.promise(), {
      actorStaff: req.platformStaff,
      retentionDays: req.body?.retention_days,
    });
    return res.json(result);
  } catch (err) {
    return sendError(res, err, 'Failed to run activity retention.');
  }
};
