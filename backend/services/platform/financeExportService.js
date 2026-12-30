const crypto = require('node:crypto');
const PDFDocument = require('pdfkit');
const ExcelJS = require('exceljs');
const { recordPlatformAudit } = require('./platformAuditService');
const { emitRiskAlertTx } = require('./financeAlertsService');

function isOwner(actorStaff, permissions) {
  return (
    actorStaff.role_key === 'PLATFORM_OWNER' ||
    (Array.isArray(permissions) && permissions.includes('platform.finance.manage'))
  );
}

async function generateExport(dbPromise, { actorStaff, permissions, reportType, exportFormat, filters = {}, ipAddress = null }) {
  const fmt = String(exportFormat || 'PDF').trim().toUpperCase();
  if (!['PDF', 'XLSX'].includes(fmt)) {
    throw Object.assign(new Error('export_format must be PDF or XLSX.'), { status: 400 });
  }
  const rType = String(reportType || 'EXPENSE_SUMMARY').trim().toUpperCase();
  if (!['EXPENSE_SUMMARY', 'BUDGET_SUMMARY', 'INCOME_RECONCILIATION'].includes(rType)) {
    throw Object.assign(new Error('Unsupported report_type.'), { status: 400 });
  }

  const owner = isOwner(actorStaff, permissions);
  const isFinance = permissions.includes('platform.finance.payment.process') || permissions.includes('platform.finance.reconcile');

  if (rType === 'INCOME_RECONCILIATION' && !owner && !isFinance) {
    throw Object.assign(new Error('Insufficient permissions to export income reconciliation reports.'), { status: 403 });
  }

  let rows = [];
  if (rType === 'EXPENSE_SUMMARY') {
    const clauses = [];
    const params = [];
    if (!owner && !isFinance) {
      if (!actorStaff.department_id) throw Object.assign(new Error('Department assignment required.'), { status: 403 });
      clauses.push('e.department_id = ?');
      params.push(actorStaff.department_id);
      clauses.push("e.expense_category NOT IN ('STAFF_SALARY', 'STAFF_FEE', 'PROJECT_MILESTONE_FEE')");
    }
    const whereSql = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
    const [expRows] = await dbPromise.query(
      `SELECT e.expense_code, e.scope_type, d.name AS department_name, e.incurred_period_key,
              e.expense_category, e.title, e.amount_inr, e.paid_total_inr, e.approval_status, e.payment_status
       FROM platform_company_expenses e
       LEFT JOIN platform_departments d ON d.department_id = e.department_id
       ${whereSql}
       ORDER BY e.expense_id DESC LIMIT 200`,
      params
    );
    rows = expRows;
  } else if (rType === 'BUDGET_SUMMARY') {
    const whereSql = !owner && !isFinance ? 'WHERE b.department_id = ?' : '';
    const params = !owner && !isFinance ? [actorStaff.department_id] : [];
    const [bRows] = await dbPromise.query(
      `SELECT b.scope_type, d.name AS department_name, b.fiscal_year, b.period_key,
              b.allocated_amount_inr, b.committed_amount_inr, b.paid_amount_inr, b.status
       FROM platform_department_budgets b
       LEFT JOIN platform_departments d ON d.department_id = b.department_id
       ${whereSql}
       ORDER BY b.period_key DESC LIMIT 200`,
      params
    );
    rows = bRows;
  } else {
    const [iRows] = await dbPromise.query(
      `SELECT income_code, income_class, source_type, fiscal_year, period_key,
              gross_amount_inr, gateway_fee_inr, net_settlement_inr, adjusted_refund_inr, payment_status, is_realised, reconciliation_status
       FROM platform_company_income ORDER BY income_id DESC LIMIT 200`
    );
    rows = iRows;
  }

  const exportedAtIso = new Date().toISOString();
  const watermarkText = `CONFIDENTIAL — Exported by ${actorStaff.name} (${actorStaff.staff_code}) at ${exportedAtIso}`;

  let buffer;
  let mimeType;
  let fileName;

  if (fmt === 'PDF') {
    mimeType = 'application/pdf';
    fileName = `checkchit_${rType.toLowerCase()}_${exportedAtIso.slice(0, 10)}.pdf`;
    buffer = await new Promise((resolve, reject) => {
      const doc = new PDFDocument({ margin: 36, size: 'A4' });
      const chunks = [];
      doc.on('data', (c) => chunks.push(c));
      doc.on('end', () => resolve(Buffer.concat(chunks)));
      doc.on('error', reject);

      doc.fontSize(14).text(`CheckChit Command Center — ${rType}`);
      doc.fontSize(9).fillColor('#555555').text(watermarkText);
      doc.moveDown(1);
      doc.fillColor('#000000').fontSize(9);
      if (rows.length === 0) {
        doc.text('No records matched the applied filters.');
      } else {
        for (const r of rows.slice(0, 60)) {
          doc.text(Object.entries(r).map(([k, v]) => `${k}: ${v ?? '-'}`).join(' | '));
          doc.moveDown(0.3);
        }
      }
      doc.end();
    });
  } else {
    mimeType = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
    fileName = `checkchit_${rType.toLowerCase()}_${exportedAtIso.slice(0, 10)}.xlsx`;
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet(rType.slice(0, 31));
    ws.addRow([watermarkText]);
    ws.addRow([]);
    if (rows.length > 0) {
      const headers = Object.keys(rows[0]);
      ws.addRow(headers);
      for (const r of rows) {
        ws.addRow(headers.map((h) => r[h]));
      }
    }
    buffer = Buffer.from(await wb.xlsx.writeBuffer());
  }

  const connection = await dbPromise.getConnection();
  try {
    await connection.beginTransaction();
    const exportUuid = crypto.randomUUID();
    await connection.query(
      `INSERT INTO platform_finance_export_logs
         (export_uuid, exported_by_staff_id, exporter_name, report_type, export_format, filters_json, watermark_text)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [exportUuid, actorStaff.staff_id, actorStaff.name, rType, fmt, JSON.stringify(filters), watermarkText]
    );
    const [[cntRow]] = await connection.query(
      `SELECT COUNT(*) AS cnt FROM platform_finance_export_logs
       WHERE exported_by_staff_id = ? AND created_at >= DATE_SUB(NOW(), INTERVAL 1 HOUR)`,
      [actorStaff.staff_id]
    );
    const [[rule]] = await connection.query(
      `SELECT threshold_count FROM platform_finance_alert_rules WHERE rule_key = 'UNUSUAL_EXPORT_BURST' LIMIT 1`
    );
    if (Number(cntRow?.cnt || 0) >= Number(rule?.threshold_count || 5)) {
      await emitRiskAlertTx(connection, {
        ruleKey: 'UNUSUAL_EXPORT_BURST',
        sourceEventKey: `EXP_BURST:${actorStaff.staff_id}:${exportedAtIso.slice(0, 13)}`,
        severity: 'HIGH',
        entityType: 'STAFF',
        entityId: actorStaff.staff_id,
        summary: `Unusual export burst (${cntRow.cnt} exports in 1h) by ${actorStaff.name}`,
        actorStaffId: actorStaff.staff_id,
        actorRoleKey: actorStaff.role_key,
      });
    }

    await recordPlatformAudit(connection, {
      actorStaffId: actorStaff.staff_id,
      actorRoleKey: actorStaff.role_key,
      actionType: 'PLATFORM_FINANCE_REPORT_EXPORTED',
      targetType: 'PLATFORM_FINANCE_EXPORT',
      targetId: exportUuid,
      outcome: 'SUCCESS',
      ipAddress,
      metadata: { report_type: rType, export_format: fmt, row_count: rows.length },
    });
    await connection.commit();
  } catch (err) {
    await connection.rollback();
    throw err;
  } finally {
    connection.release();
  }

  return { buffer, mimeType, fileName, watermarkText };
}

module.exports = { generateExport };
