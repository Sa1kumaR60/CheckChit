const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawn } = require('node:child_process');
const { recordPlatformAudit } = require('./platformAuditService');

const MAX_EVIDENCE_BYTES = 10 * 1024 * 1024;
const DEFAULT_CLAMSCAN_TIMEOUT_MS = 60000;
const DEFAULT_CLAMAV_MAX_DB_AGE_HOURS = 48;
const DEFAULT_CLAMSCAN_MAX_CONCURRENCY = 2;
const QUARANTINE_DIR = path.resolve(__dirname, '../../storage/finance_evidence_quarantine');
const CLEAN_DIR = path.resolve(__dirname, '../../storage/finance_evidence');

const ALLOWED_MIME_TYPES = new Set(['application/pdf', 'image/png', 'image/jpeg', 'image/webp']);
const VALID_ENTITY_TYPES = new Set(['EXPENSE', 'PAYMENT', 'PAYMENT_CORRECTION', 'REVERSAL', 'DISCREPANCY']);

function verifyMagicBytes(buffer, mimeType) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 12) return false;
  if (mimeType === 'application/pdf') {
    return buffer.subarray(0, 5).toString('ascii') === '%PDF-';
  }
  if (mimeType === 'image/png') {
    return buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4e && buffer[3] === 0x47;
  }
  if (mimeType === 'image/jpeg') {
    return buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff;
  }
  if (mimeType === 'image/webp') {
    return buffer.subarray(0, 4).toString('ascii') === 'RIFF' && buffer.subarray(8, 12).toString('ascii') === 'WEBP';
  }
  return false;
}

function resolveClamscanConfig(env = process.env) {
  const binPath = String(env.FINANCE_CLAMSCAN_PATH || env.CLAMSCAN_PATH || 'clamscan').trim() || 'clamscan';
  const dbDir = String(env.FINANCE_CLAMSCAN_DB_DIR || env.CLAMAV_DB_DIR || '').trim() || null;
  const rawTimeout = Number(env.FINANCE_CLAMSCAN_TIMEOUT_MS);
  const timeoutMs = Number.isFinite(rawTimeout) && rawTimeout > 0 ? Math.floor(rawTimeout) : DEFAULT_CLAMSCAN_TIMEOUT_MS;
  const rawMaxAge = Number(env.FINANCE_CLAMSCAN_MAX_DB_AGE_HOURS);
  const maxDbAgeHours =
    Number.isFinite(rawMaxAge) && rawMaxAge > 0 ? rawMaxAge : DEFAULT_CLAMAV_MAX_DB_AGE_HOURS;
  const rawConc = Number(env.FINANCE_CLAMSCAN_MAX_CONCURRENCY);
  const maxConcurrency =
    Number.isFinite(rawConc) && rawConc >= 1 ? Math.floor(rawConc) : DEFAULT_CLAMSCAN_MAX_CONCURRENCY;
  return { binPath, dbDir, timeoutMs, maxDbAgeHours, maxConcurrency };
}

let activeScanCount = 0;
const scanWaitQueue = [];

async function runWithScanSlot(maxConcurrency, taskFn) {
  const limit = Math.max(1, Number(maxConcurrency) || DEFAULT_CLAMSCAN_MAX_CONCURRENCY);
  if (activeScanCount >= limit) {
    await new Promise((resolve) => scanWaitQueue.push(resolve));
  }
  activeScanCount += 1;
  try {
    return await taskFn();
  } finally {
    activeScanCount -= 1;
    const next = scanWaitQueue.shift();
    if (next) next();
  }
}

function getScanConcurrencyState() {
  return { activeScans: activeScanCount, queuedScans: scanWaitQueue.length };
}

function spawnClamscanAsync(binPath, args, timeoutMs) {
  return new Promise((resolve) => {
    let settled = false;
    let timedOut = false;
    let child;

    const finish = (result) => {
      if (settled) return;
      settled = true;
      resolve(result);
    };

    try {
      child = spawn(binPath, args, {
        shell: false,
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
    } catch {
      finish({ status: 'QUARANTINED', scanner: 'clamscan_unavailable' });
      return;
    }

    const timer = setTimeout(() => {
      timedOut = true;
      try {
        child.kill('SIGKILL');
      } catch {
        try {
          child.kill();
        } catch {
          // ignore kill failure
        }
      }
      finish({ status: 'QUARANTINED', scanner: 'clamscan_timeout' });
    }, timeoutMs);

    child.stdout?.resume();
    child.stderr?.resume();

    child.on('error', (err) => {
      clearTimeout(timer);
      if (err && err.code === 'ETIMEDOUT') {
        finish({ status: 'QUARANTINED', scanner: 'clamscan_timeout' });
      } else {
        finish({ status: 'QUARANTINED', scanner: 'clamscan_unavailable' });
      }
    });

    child.on('close', (code, signal) => {
      clearTimeout(timer);
      if (timedOut || signal) {
        finish({ status: 'QUARANTINED', scanner: 'clamscan_timeout' });
        return;
      }
      if (code === 0) {
        finish({ status: 'CLEAN', scanner: 'clamscan' });
        return;
      }
      if (code === 1) {
        finish({ status: 'REJECTED', scanner: 'clamscan' });
        return;
      }
      finish({ status: 'QUARANTINED', scanner: 'clamscan_uncertain' });
    });
  });
}

function findNonEmptyDbFile(dbDir, baseNames) {
  for (const name of baseNames) {
    const candidate = path.join(dbDir, name);
    try {
      const st = fs.statSync(candidate);
      if (st.isFile() && st.size > 0) {
        return { path: candidate, mtimeMs: st.mtimeMs };
      }
    } catch {
      // ignore missing/unreadable file and try next candidate
    }
  }
  return null;
}

/**
 * Verifies that the configured ClamAV database directory exists, contains
 * non-empty main and daily signature databases, and is within the freshness window.
 */
function verifyClamavDatabase(dbDir, maxDbAgeHours = DEFAULT_CLAMAV_MAX_DB_AGE_HOURS, nowMs = Date.now()) {
  try {
    const dirStat = fs.statSync(dbDir);
    if (!dirStat.isDirectory()) return { ok: false, reason: 'clamscan_db_missing' };
  } catch {
    return { ok: false, reason: 'clamscan_db_missing' };
  }

  const mainDb = findNonEmptyDbFile(dbDir, ['main.cvd', 'main.cld']);
  const dailyDb = findNonEmptyDbFile(dbDir, ['daily.cvd', 'daily.cld']);
  if (!mainDb || !dailyDb) {
    return { ok: false, reason: 'clamscan_db_missing' };
  }

  const newestMtimeMs = Math.max(mainDb.mtimeMs, dailyDb.mtimeMs);
  const ageHours = (nowMs - newestMtimeMs) / (1000 * 60 * 60);
  if (!Number.isFinite(ageHours) || ageHours > maxDbAgeHours) {
    return { ok: false, reason: 'clamscan_db_stale' };
  }

  return { ok: true, ageHours };
}

/**
 * Pluggable asynchronous malware scanner adapter.
 * Fails closed: returns { status: 'QUARANTINED' } whenever scanning is unconfigured,
 * unavailable, timed out, backed by a missing/stale/corrupt DB, or uncertain.
 */
async function runMalwareScan(filePath, env = process.env, customScanner = null) {
  if (typeof customScanner === 'function') {
    return await customScanner(filePath);
  }
  const mode = String(env.FINANCE_MALWARE_SCANNER || '').trim().toLowerCase();
  if (!mode || mode === 'disabled' || mode === 'none') {
    return { status: 'QUARANTINED', scanner: 'UNCONFIGURED' };
  }
  if (mode === 'clamscan') {
    const { binPath, dbDir, timeoutMs, maxDbAgeHours, maxConcurrency } = resolveClamscanConfig(env);
    if (dbDir) {
      const dbCheck = verifyClamavDatabase(dbDir, maxDbAgeHours);
      if (!dbCheck.ok) {
        return { status: 'QUARANTINED', scanner: dbCheck.reason };
      }
    }
    const args = ['--no-summary'];
    if (dbDir) args.push(`--database=${dbDir}`);
    args.push('--', filePath);

    return runWithScanSlot(maxConcurrency, () => spawnClamscanAsync(binPath, args, timeoutMs));
  }
  return { status: 'QUARANTINED', scanner: 'unknown_scanner' };
}

async function uploadEvidence(
  dbPromise,
  { actorStaff, entityType, entityId, originalFilename, mimeType, buffer, ipAddress = null, customScanner = null }
) {
  const cleanEntityType = String(entityType || '').trim().toUpperCase();
  if (!VALID_ENTITY_TYPES.has(cleanEntityType)) {
    throw Object.assign(new Error('Invalid evidence entity_type.'), { status: 400 });
  }
  const numEntityId = Number(entityId);
  if (!Number.isInteger(numEntityId) || numEntityId <= 0) {
    throw Object.assign(new Error('Valid entity_id is required.'), { status: 400 });
  }
  const cleanMime = String(mimeType || '').trim().toLowerCase();
  if (!ALLOWED_MIME_TYPES.has(cleanMime)) {
    throw Object.assign(new Error('Unsupported evidence MIME type. Allowed: PDF, PNG, JPEG, WebP.'), { status: 400 });
  }
  if (!Buffer.isBuffer(buffer) || buffer.length === 0 || buffer.length > MAX_EVIDENCE_BYTES) {
    throw Object.assign(new Error('Evidence file size must be between 1 byte and 10 MB.'), { status: 400 });
  }
  if (!verifyMagicBytes(buffer, cleanMime)) {
    throw Object.assign(new Error('File signature does not match declared MIME type.'), { status: 400 });
  }

  await fs.promises.mkdir(QUARANTINE_DIR, { recursive: true });
  await fs.promises.mkdir(CLEAN_DIR, { recursive: true });

  const storageKey = crypto.randomUUID();
  const quarantinePath = path.join(QUARANTINE_DIR, storageKey);
  const cleanPath = path.join(CLEAN_DIR, storageKey);
  const sha256 = crypto.createHash('sha256').update(buffer).digest('hex');
  const safeName = path.basename(String(originalFilename || 'evidence')).slice(0, 255);

  await fs.promises.writeFile(quarantinePath, buffer);
  let scan;
  try {
    scan = await runMalwareScan(quarantinePath, process.env, customScanner);
  } catch {
    scan = { status: 'QUARANTINED', scanner: 'scanner_exception' };
  }

  let finalScanStatus = 'QUARANTINED';
  if (scan && scan.status === 'CLEAN') {
    await fs.promises.rename(quarantinePath, cleanPath);
    finalScanStatus = 'CLEAN';
  } else if (scan && scan.status === 'REJECTED') {
    finalScanStatus = 'REJECTED';
  }

  const connection = await dbPromise.getConnection();
  try {
    await connection.beginTransaction();
    const [ins] = await connection.query(
      `INSERT INTO platform_expense_evidence (
         evidence_uuid, entity_type, entity_id, original_filename, mime_type, file_size_bytes,
         storage_key, sha256_hex, scan_status, scanner_name, scanned_at, uploaded_by_staff_id
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        crypto.randomUUID(),
        cleanEntityType,
        numEntityId,
        safeName,
        cleanMime,
        buffer.length,
        storageKey,
        sha256,
        finalScanStatus,
        scan?.scanner || 'UNCONFIGURED',
        finalScanStatus === 'QUARANTINED' ? null : new Date(),
        actorStaff.staff_id,
      ]
    );
    await recordPlatformAudit(connection, {
      actorStaffId: actorStaff.staff_id,
      actorRoleKey: actorStaff.role_key,
      actionType: 'PLATFORM_FINANCE_EVIDENCE_UPLOADED',
      targetType: 'PLATFORM_FINANCE_EVIDENCE',
      targetId: String(ins.insertId),
      outcome: finalScanStatus === 'REJECTED' ? 'DENIED' : 'SUCCESS',
      ipAddress,
      metadata: {
        entity_type: cleanEntityType,
        entity_id: numEntityId,
        mime_type: cleanMime,
        file_size_bytes: buffer.length,
        scan_status: finalScanStatus,
      },
    });
    await connection.commit();
    return {
      evidence_id: ins.insertId,
      entity_type: cleanEntityType,
      entity_id: numEntityId,
      original_filename: safeName,
      mime_type: cleanMime,
      file_size_bytes: buffer.length,
      sha256_hex: sha256,
      scan_status: finalScanStatus,
    };
  } catch (err) {
    await connection.rollback();
    await fs.promises.rm(cleanPath, { force: true }).catch(() => {});
    await fs.promises.rm(quarantinePath, { force: true }).catch(() => {});
    throw err;
  } finally {
    connection.release();
  }
}

async function getEvidenceForDownload(dbPromise, { actorStaff, permissions, evidenceId }) {
  const eId = Number(evidenceId);
  if (!Number.isInteger(eId) || eId <= 0) throw Object.assign(new Error('Valid evidenceId is required.'), { status: 400 });

  const [[ev]] = await dbPromise.query(`SELECT * FROM platform_expense_evidence WHERE evidence_id = ? LIMIT 1`, [eId]);
  if (!ev) throw Object.assign(new Error('Evidence record not found.'), { status: 404 });

  if (ev.scan_status !== 'CLEAN') {
    throw Object.assign(new Error(`Evidence cannot be downloaded while scan_status is ${ev.scan_status}.`), { status: 403 });
  }

  const perms = Array.isArray(permissions) ? permissions : [];
  const isOwner = actorStaff.role_key === 'PLATFORM_OWNER' || perms.includes('platform.finance.manage');
  const isFinance = perms.includes('platform.finance.payment.process') || perms.includes('platform.finance.reconcile');

  if (!isOwner) {
    if (ev.entity_type === 'EXPENSE') {
      const [[exp]] = await dbPromise.query(
        `SELECT department_id, expense_category, submitted_by_staff_id FROM platform_company_expenses WHERE expense_id = ? LIMIT 1`,
        [ev.entity_id]
      );
      if (!exp) throw Object.assign(new Error('Linked expense not found.'), { status: 404 });
      if (['STAFF_SALARY', 'STAFF_FEE', 'PROJECT_MILESTONE_FEE'].includes(exp.expense_category)) {
        throw Object.assign(new Error('Individual salary/compensation evidence is restricted to Platform Owner.'), { status: 403 });
      }
      const sameDept = exp.department_id && Number(exp.department_id) === Number(actorStaff.department_id);
      const isSubmitter = Number(exp.submitted_by_staff_id) === Number(actorStaff.staff_id);
      if (!isFinance && !sameDept && !isSubmitter) {
        throw Object.assign(new Error('Access denied to this expense evidence.'), { status: 403 });
      }
    } else if (!isFinance && Number(ev.uploaded_by_staff_id) !== Number(actorStaff.staff_id)) {
      throw Object.assign(new Error('Access denied to this evidence.'), { status: 403 });
    }
  }

  const cleanPath = path.join(CLEAN_DIR, path.basename(ev.storage_key));
  if (!fs.existsSync(cleanPath)) {
    throw Object.assign(new Error('Evidence file is unavailable.'), { status: 404 });
  }

  return {
    evidence_id: ev.evidence_id,
    original_filename: ev.original_filename,
    mime_type: ev.mime_type,
    buffer: fs.readFileSync(cleanPath),
  };
}

module.exports = {
  MAX_EVIDENCE_BYTES,
  DEFAULT_CLAMSCAN_TIMEOUT_MS,
  DEFAULT_CLAMAV_MAX_DB_AGE_HOURS,
  DEFAULT_CLAMSCAN_MAX_CONCURRENCY,
  verifyMagicBytes,
  resolveClamscanConfig,
  verifyClamavDatabase,
  getScanConcurrencyState,
  runMalwareScan,
  uploadEvidence,
  getEvidenceForDownload,
};
