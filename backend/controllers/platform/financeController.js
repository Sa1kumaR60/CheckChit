const multer = require('multer');
const db = require('../../db');
const budgetService = require('../../services/platform/financeBudgetService');
const expenseService = require('../../services/platform/financeExpenseService');
const incomeService = require('../../services/platform/financeIncomeService');
const evidenceService = require('../../services/platform/financeEvidenceService');
const exportService = require('../../services/platform/financeExportService');
const alertsService = require('../../services/platform/financeAlertsService');

const uploadMiddleware = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: evidenceService.MAX_EVIDENCE_BYTES },
}).single('file');

function sendError(res, error, fallbackMsg) {
  const status = Number(error?.status) || 500;
  if (status >= 500) {
    console.error('[platform.finance]', error?.code || error?.message);
    return res.status(500).json({ message: fallbackMsg || 'Internal finance error.' });
  }
  return res.status(status).json({ message: error.message, ...(error.code ? { code: error.code } : {}) });
}

exports.getOverview = async (req, res) => {
  try {
    const data = await expenseService.getFinanceOverview(db.promise(), {
      actorStaff: req.platformStaff,
      permissions: req.platformStaff?.permissions || [],
      periodKey: req.query?.period_key || null,
      departmentId: req.query?.department_id || null,
    });
    return res.json(data);
  } catch (err) {
    return sendError(res, err, 'Failed to load finance overview.');
  }
};

exports.listBudgets = async (req, res) => {
  try {
    const data = await budgetService.listBudgets(db.promise(), {
      actorStaff: req.platformStaff,
      permissions: req.platformStaff?.permissions || [],
      periodKey: req.query?.period_key || null,
      fiscalYear: req.query?.fiscal_year || null,
      departmentId: req.query?.department_id || null,
    });
    return res.json(data);
  } catch (err) {
    return sendError(res, err, 'Failed to load budgets.');
  }
};

exports.createBudgetDirect = async (req, res) => {
  try {
    const budget = await budgetService.createBudgetDirect(db.promise(), {
      actorStaff: req.platformStaff,
      payload: req.body || {},
      ipAddress: req.ip || null,
    });
    return res.status(201).json({ budget });
  } catch (err) {
    return sendError(res, err, 'Failed to create budget.');
  }
};

exports.listBudgetRequests = async (req, res) => {
  try {
    const data = await budgetService.listBudgetRequests(db.promise(), {
      actorStaff: req.platformStaff,
      permissions: req.platformStaff?.permissions || [],
    });
    return res.json(data);
  } catch (err) {
    return sendError(res, err, 'Failed to load budget requests.');
  }
};

exports.submitBudgetRequest = async (req, res) => {
  try {
    const request = await budgetService.submitBudgetRequest(db.promise(), {
      actorStaff: req.platformStaff,
      permissions: req.platformStaff?.permissions || [],
      payload: req.body || {},
      ipAddress: req.ip || null,
    });
    return res.status(201).json({ request });
  } catch (err) {
    return sendError(res, err, 'Failed to submit budget request.');
  }
};

exports.reviseBudgetRequest = async (req, res) => {
  try {
    const request = await budgetService.reviseBudgetRequest(db.promise(), {
      actorStaff: req.platformStaff,
      actorPassword: req.body?.actorPassword,
      totpCode: req.body?.totpCode,
      budgetRequestId: req.params.budgetRequestId,
      payload: req.body || {},
      ipAddress: req.ip || null,
    });
    return res.json({ request });
  } catch (err) {
    return sendError(res, err, 'Failed to revise budget request.');
  }
};

exports.decideBudgetRequest = async (req, res) => {
  try {
    const request = await budgetService.decideBudgetRequest(db.promise(), {
      actorStaff: req.platformStaff,
      actorPassword: req.body?.actorPassword,
      totpCode: req.body?.totpCode,
      budgetRequestId: req.params.budgetRequestId,
      decision: req.body?.decision,
      decisionNote: req.body?.decision_note,
      delegatedPerLimit: req.body?.delegated_limit_per_expense_inr,
      delegatedMonthlyLimit: req.body?.delegated_monthly_limit_inr,
      ipAddress: req.ip || null,
    });
    return res.json({ request });
  } catch (err) {
    return sendError(res, err, 'Failed to decide budget request.');
  }
};

exports.listExpenses = async (req, res) => {
  try {
    const data = await expenseService.listExpenses(db.promise(), {
      actorStaff: req.platformStaff,
      permissions: req.platformStaff?.permissions || [],
      periodKey: req.query?.period_key || null,
      departmentId: req.query?.department_id || null,
      approvalStatus: req.query?.approval_status || null,
    });
    return res.json(data);
  } catch (err) {
    return sendError(res, err, 'Failed to load expenses.');
  }
};

exports.submitExpense = async (req, res) => {
  try {
    const expense = await expenseService.submitExpense(db.promise(), {
      actorStaff: req.platformStaff,
      permissions: req.platformStaff?.permissions || [],
      payload: req.body || {},
      ipAddress: req.ip || null,
    });
    return res.status(201).json({ expense });
  } catch (err) {
    return sendError(res, err, 'Failed to submit expense.');
  }
};

exports.decideExpense = async (req, res) => {
  try {
    const expense = await expenseService.decideExpense(db.promise(), {
      actorStaff: req.platformStaff,
      permissions: req.platformStaff?.permissions || [],
      actorPassword: req.body?.actorPassword,
      totpCode: req.body?.totpCode,
      expenseId: req.params.expenseId,
      decision: req.body?.decision,
      note: req.body?.note,
      ipAddress: req.ip || null,
    });
    return res.json({ expense });
  } catch (err) {
    return sendError(res, err, 'Failed to decide expense.');
  }
};

exports.cancelApprovedExpense = async (req, res) => {
  try {
    const expense = await expenseService.cancelApprovedExpense(db.promise(), {
      actorStaff: req.platformStaff,
      permissions: req.platformStaff?.permissions || [],
      expenseId: req.params.expenseId,
      reason: req.body?.reason,
      ipAddress: req.ip || null,
    });
    return res.json({ expense });
  } catch (err) {
    return sendError(res, err, 'Failed to cancel expense.');
  }
};

exports.assignExpensePayment = async (req, res) => {
  try {
    const expense = await expenseService.assignExpensePayment(db.promise(), {
      actorStaff: req.platformStaff,
      actorPassword: req.body?.actorPassword,
      totpCode: req.body?.totpCode,
      expenseId: req.params.expenseId,
      assigneeStaffId: req.body?.assigned_payment_staff_id,
      reason: req.body?.reason,
      ipAddress: req.ip || null,
    });
    return res.json({ expense });
  } catch (err) {
    return sendError(res, err, 'Failed to assign expense payment.');
  }
};

exports.processExpensePayment = async (req, res) => {
  try {
    const payment = await expenseService.processExpensePayment(db.promise(), {
      actorStaff: req.platformStaff,
      permissions: req.platformStaff?.permissions || [],
      actorPassword: req.body?.actorPassword,
      totpCode: req.body?.totpCode,
      expenseId: req.params.expenseId,
      payload: req.body || {},
      ipAddress: req.ip || null,
    });
    return res.status(201).json({ payment });
  } catch (err) {
    return sendError(res, err, 'Failed to process expense payment.');
  }
};

exports.requestPaymentCorrection = async (req, res) => {
  try {
    const correction = await expenseService.requestPaymentCorrection(db.promise(), {
      actorStaff: req.platformStaff,
      paymentId: req.params.paymentId,
      payload: req.body || {},
      ipAddress: req.ip || null,
    });
    return res.status(201).json({ correction });
  } catch (err) {
    return sendError(res, err, 'Failed to submit payment correction.');
  }
};

exports.decidePaymentCorrection = async (req, res) => {
  try {
    const correction = await expenseService.decidePaymentCorrection(db.promise(), {
      actorStaff: req.platformStaff,
      actorPassword: req.body?.actorPassword,
      totpCode: req.body?.totpCode,
      correctionId: req.params.correctionId,
      decision: req.body?.decision,
      decisionNote: req.body?.decision_note,
      ipAddress: req.ip || null,
    });
    return res.json({ correction });
  } catch (err) {
    return sendError(res, err, 'Failed to decide payment correction.');
  }
};

exports.initiateExpenseReversal = async (req, res) => {
  try {
    const reversal = await expenseService.initiateExpenseReversal(db.promise(), {
      actorStaff: req.platformStaff,
      permissions: req.platformStaff?.permissions || [],
      expenseId: req.params.expenseId,
      payload: req.body || {},
      ipAddress: req.ip || null,
    });
    return res.status(201).json({ reversal });
  } catch (err) {
    return sendError(res, err, 'Failed to initiate reversal.');
  }
};

exports.decideExpenseReversal = async (req, res) => {
  try {
    const reversal = await expenseService.decideExpenseReversal(db.promise(), {
      actorStaff: req.platformStaff,
      actorPassword: req.body?.actorPassword,
      totpCode: req.body?.totpCode,
      reversalId: req.params.reversalId,
      decision: req.body?.decision,
      decisionNote: req.body?.decision_note,
      ipAddress: req.ip || null,
    });
    return res.json({ reversal });
  } catch (err) {
    return sendError(res, err, 'Failed to decide reversal.');
  }
};

exports.listVendors = async (_req, res) => {
  try {
    return res.json(await expenseService.listVendors(db.promise()));
  } catch (err) {
    return sendError(res, err, 'Failed to load vendors.');
  }
};

exports.createVendor = async (req, res) => {
  try {
    const vendor = await expenseService.createVendor(db.promise(), {
      actorStaff: req.platformStaff,
      payload: req.body || {},
      ipAddress: req.ip || null,
    });
    return res.status(201).json({ vendor });
  } catch (err) {
    return sendError(res, err, 'Failed to create vendor.');
  }
};

exports.createVendorCredit = async (req, res) => {
  try {
    const credit = await expenseService.createVendorCredit(db.promise(), {
      actorStaff: req.platformStaff,
      payload: req.body || {},
      ipAddress: req.ip || null,
    });
    return res.status(201).json({ credit });
  } catch (err) {
    return sendError(res, err, 'Failed to create vendor credit.');
  }
};

exports.utilizeVendorCredit = async (req, res) => {
  try {
    const credit = await expenseService.utilizeVendorCredit(db.promise(), {
      actorStaff: req.platformStaff,
      creditId: req.params.creditId,
      appliedExpenseId: req.body?.applied_expense_id,
      amountInr: req.body?.amount_inr,
      ipAddress: req.ip || null,
    });
    return res.json({ credit });
  } catch (err) {
    return sendError(res, err, 'Failed to utilize vendor credit.');
  }
};

exports.createRecurringTemplate = async (req, res) => {
  try {
    const template = await expenseService.createRecurringTemplate(db.promise(), {
      actorStaff: req.platformStaff,
      payload: req.body || {},
      ipAddress: req.ip || null,
    });
    return res.status(201).json({ template });
  } catch (err) {
    return sendError(res, err, 'Failed to create recurring template.');
  }
};

exports.generateRecurringExpenses = async (req, res) => {
  try {
    const result = await expenseService.generateRecurringExpenses(db.promise(), {
      actorStaff: req.platformStaff,
      periodKey: req.body?.period_key,
      ipAddress: req.ip || null,
    });
    return res.json(result);
  } catch (err) {
    return sendError(res, err, 'Failed to generate recurring expenses.');
  }
};

exports.requestRecurringAmountChange = async (req, res) => {
  try {
    const change = await expenseService.requestRecurringAmountChange(db.promise(), {
      actorStaff: req.platformStaff,
      templateId: req.params.templateId,
      newAmountInr: req.body?.new_amount_inr,
      reason: req.body?.reason,
      ipAddress: req.ip || null,
    });
    return res.status(201).json({ change });
  } catch (err) {
    return sendError(res, err, 'Failed to request recurring amount change.');
  }
};

exports.decideRecurringAmountChange = async (req, res) => {
  try {
    const change = await expenseService.decideRecurringAmountChange(db.promise(), {
      actorStaff: req.platformStaff,
      actorPassword: req.body?.actorPassword,
      totpCode: req.body?.totpCode,
      changeId: req.params.changeId,
      decision: req.body?.decision,
      decisionNote: req.body?.decision_note,
      ipAddress: req.ip || null,
    });
    return res.json({ change });
  } catch (err) {
    return sendError(res, err, 'Failed to decide recurring amount change.');
  }
};

exports.listStaffCompensation = async (req, res) => {
  try {
    return res.json(await expenseService.listStaffCompensation(db.promise(), { staffId: req.params.staffId || null }));
  } catch (err) {
    return sendError(res, err, 'Failed to load staff compensation.');
  }
};

exports.upsertStaffCompensation = async (req, res) => {
  try {
    const compensation = await expenseService.upsertStaffCompensation(db.promise(), {
      actorStaff: req.platformStaff,
      actorPassword: req.body?.actorPassword,
      totpCode: req.body?.totpCode,
      staffId: req.params.staffId,
      payload: req.body || {},
      ipAddress: req.ip || null,
    });
    return res.status(201).json({ compensation });
  } catch (err) {
    return sendError(res, err, 'Failed to record staff compensation.');
  }
};

exports.listFinanceAuthorizations = async (_req, res) => {
  try {
    return res.json(await expenseService.listFinanceAuthorizations(db.promise()));
  } catch (err) {
    return sendError(res, err, 'Failed to load finance authorizations.');
  }
};

exports.upsertFinanceAuthorization = async (req, res) => {
  try {
    const authorization = await expenseService.upsertFinanceAuthorization(db.promise(), {
      actorStaff: req.platformStaff,
      actorPassword: req.body?.actorPassword,
      totpCode: req.body?.totpCode,
      staffId: req.params.staffId,
      payload: req.body || {},
      ipAddress: req.ip || null,
    });
    return res.json({ authorization });
  } catch (err) {
    return sendError(res, err, 'Failed to update finance authorization.');
  }
};

exports.listIncome = async (req, res) => {
  try {
    return res.json(
      await incomeService.listIncome(db.promise(), {
        fiscalYear: req.query?.fiscal_year || null,
        periodKey: req.query?.period_key || null,
        incomeClass: req.query?.income_class || null,
      })
    );
  } catch (err) {
    return sendError(res, err, 'Failed to load company income.');
  }
};

exports.recordManualIncome = async (req, res) => {
  try {
    const income = await incomeService.recordManualIncome(db.promise(), {
      actorStaff: req.platformStaff,
      payload: req.body || {},
      ipAddress: req.ip || null,
    });
    return res.status(201).json({ income });
  } catch (err) {
    return sendError(res, err, 'Failed to record income.');
  }
};

exports.recordIncomeRefundAdjustment = async (req, res) => {
  try {
    const result = await incomeService.recordIncomeRefundAdjustment(db.promise(), {
      actorStaff: req.platformStaff,
      actorPassword: req.body?.actorPassword,
      totpCode: req.body?.totpCode,
      incomeId: req.params.incomeId,
      adjustmentType: req.body?.adjustment_type,
      amountInr: req.body?.adjustment_amount_inr,
      providerRefundRef: req.body?.provider_refund_ref,
      reason: req.body?.reason,
      ipAddress: req.ip || null,
    });
    return res.status(201).json(result);
  } catch (err) {
    return sendError(res, err, 'Failed to record income refund adjustment.');
  }
};

exports.syncSubscriptions = async (req, res) => {
  try {
    const result = await incomeService.syncSubscriptionsReadOnly(db.promise(), {
      actorStaff: req.platformStaff,
      ipAddress: req.ip || null,
    });
    return res.json(result);
  } catch (err) {
    return sendError(res, err, 'Failed to sync subscription income.');
  }
};

exports.listDiscrepancies = async (_req, res) => {
  try {
    return res.json(await incomeService.listDiscrepancies(db.promise()));
  } catch (err) {
    return sendError(res, err, 'Failed to load discrepancies.');
  }
};

exports.proposeDiscrepancyResolution = async (req, res) => {
  try {
    const discrepancy = await incomeService.proposeDiscrepancyResolution(db.promise(), {
      actorStaff: req.platformStaff,
      discrepancyId: req.params.discrepancyId,
      proposedResolution: req.body?.proposed_resolution,
      ipAddress: req.ip || null,
    });
    return res.json({ discrepancy });
  } catch (err) {
    return sendError(res, err, 'Failed to propose resolution.');
  }
};

exports.decideDiscrepancyResolution = async (req, res) => {
  try {
    const discrepancy = await incomeService.decideDiscrepancyResolution(db.promise(), {
      actorStaff: req.platformStaff,
      actorPassword: req.body?.actorPassword,
      totpCode: req.body?.totpCode,
      discrepancyId: req.params.discrepancyId,
      decision: req.body?.decision,
      decisionNote: req.body?.decision_note,
      ipAddress: req.ip || null,
    });
    return res.json({ discrepancy });
  } catch (err) {
    return sendError(res, err, 'Failed to decide discrepancy.');
  }
};

exports.uploadEvidence = (req, res) => {
  uploadMiddleware(req, res, async (multerErr) => {
    if (multerErr) {
      return res.status(400).json({ message: multerErr.message || 'Evidence upload failed.' });
    }
    try {
      const evidence = await evidenceService.uploadEvidence(db.promise(), {
        actorStaff: req.platformStaff,
        entityType: req.body?.entity_type,
        entityId: req.body?.entity_id,
        originalFilename: req.file?.originalname,
        mimeType: req.file?.mimetype,
        buffer: req.file?.buffer,
        ipAddress: req.ip || null,
      });
      return res.status(201).json({ evidence });
    } catch (err) {
      return sendError(res, err, 'Failed to store evidence.');
    }
  });
};

exports.downloadEvidence = async (req, res) => {
  try {
    const file = await evidenceService.getEvidenceForDownload(db.promise(), {
      actorStaff: req.platformStaff,
      permissions: req.platformStaff?.permissions || [],
      evidenceId: req.params.evidenceId,
    });
    res.setHeader('Content-Type', file.mime_type);
    res.setHeader('Content-Disposition', `attachment; filename="${file.original_filename.replace(/"/g, '')}"`);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    return res.send(file.buffer);
  } catch (err) {
    return sendError(res, err, 'Failed to download evidence.');
  }
};

exports.exportReport = async (req, res) => {
  try {
    const result = await exportService.generateExport(db.promise(), {
      actorStaff: req.platformStaff,
      permissions: req.platformStaff?.permissions || [],
      reportType: req.query?.report_type || req.body?.report_type,
      exportFormat: req.query?.export_format || req.body?.export_format,
      filters: req.query || {},
      ipAddress: req.ip || null,
    });
    res.setHeader('Content-Type', result.mimeType);
    res.setHeader('Content-Disposition', `attachment; filename="${result.fileName}"`);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    return res.send(result.buffer);
  } catch (err) {
    return sendError(res, err, 'Failed to export financial report.');
  }
};

exports.listRiskAlerts = async (req, res) => {
  try {
    return res.json(await alertsService.listRiskAlerts(db.promise(), { status: req.query?.status || null }));
  } catch (err) {
    return sendError(res, err, 'Failed to load risk alerts.');
  }
};

exports.acknowledgeAlert = async (req, res) => {
  try {
    const alert = await alertsService.acknowledgeAlert(db.promise(), {
      actorStaff: req.platformStaff,
      alertId: req.params.alertId,
      note: req.body?.note,
      ipAddress: req.ip || null,
    });
    return res.json({ alert });
  } catch (err) {
    return sendError(res, err, 'Failed to acknowledge risk alert.');
  }
};

exports.resolveAlert = async (req, res) => {
  try {
    const alert = await alertsService.resolveAlert(db.promise(), {
      actorStaff: req.platformStaff,
      actorPassword: req.body?.actorPassword,
      totpCode: req.body?.totpCode,
      alertId: req.params.alertId,
      resolutionReason: req.body?.resolution_reason,
      ipAddress: req.ip || null,
    });
    return res.json({ alert });
  } catch (err) {
    return sendError(res, err, 'Failed to resolve risk alert.');
  }
};

exports.updateAlertRule = async (req, res) => {
  try {
    const rule = await alertsService.updateAlertRule(db.promise(), {
      actorStaff: req.platformStaff,
      actorPassword: req.body?.actorPassword,
      totpCode: req.body?.totpCode,
      ruleKey: req.params.ruleKey,
      thresholdAmountInr: req.body?.threshold_amount_inr,
      thresholdCount: req.body?.threshold_count,
      isEnabled: req.body?.is_enabled,
      ipAddress: req.ip || null,
    });
    return res.json({ rule });
  } catch (err) {
    return sendError(res, err, 'Failed to update alert rule.');
  }
};
