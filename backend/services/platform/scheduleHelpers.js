const DEFAULT_SCHEDULE = {
  schedule_source: 'COMPANY_DEFAULT',
  schedule_ref_id: null,
  schedule_version: 1,
  timezone: 'Asia/Kolkata',
  weekly_off_days: ['SAT', 'SUN'],
  shift_start_time: '09:30:00',
  shift_end_time: '18:30:00',
  is_overnight_shift: 0,
  late_grace_minutes: 15,
  half_day_minutes: 240,
  full_day_minutes: 480,
  auto_checkout_hours: 24,
};

const WEEKDAY_MAP = {
  Sun: 'SUN',
  Mon: 'MON',
  Tue: 'TUE',
  Wed: 'WED',
  Thu: 'THU',
  Fri: 'FRI',
  Sat: 'SAT',
};

function parseJsonArray(val, fallback) {
  if (Array.isArray(val)) return val;
  if (typeof val === 'string') {
    try {
      const parsed = JSON.parse(val);
      if (Array.isArray(parsed)) return parsed;
    } catch {
      return fallback;
    }
  }
  return fallback;
}

function isValidTimeZone(tz) {
  if (typeof tz !== 'string' || !tz.trim()) return false;
  try {
    Intl.DateTimeFormat('en-US', { timeZone: tz.trim() }).format(new Date());
    return true;
  } catch {
    return false;
  }
}

function getLocalParts(utcDate, timeZone = 'Asia/Kolkata') {
  const dt = utcDate instanceof Date ? utcDate : new Date(utcDate);
  const tz = isValidTimeZone(timeZone) ? timeZone : 'Asia/Kolkata';
  const fmt = new Intl.DateTimeFormat('en-CA', {
    timeZone: tz,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    weekday: 'short',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  });
  const parts = Object.fromEntries(fmt.formatToParts(dt).map((p) => [p.type, p.value]));
  const hour = parts.hour === '24' ? '00' : parts.hour;
  const dateStr = `${parts.year}-${parts.month}-${parts.day}`;
  const timeStr = `${hour}:${parts.minute}:${parts.second}`;
  const minutesOfDay = Number(hour) * 60 + Number(parts.minute);
  return {
    dateStr,
    timeStr,
    minutesOfDay,
    weekdayCode: WEEKDAY_MAP[parts.weekday] || 'MON',
    year: Number(parts.year),
    month: Number(parts.month),
    day: Number(parts.day),
  };
}

function addDaysYmd(ymd, deltaDays) {
  const [y, m, d] = String(ymd).slice(0, 10).split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + deltaDays));
  return dt.toISOString().slice(0, 10);
}

function timeStrToMinutes(tStr) {
  const [h, m] = String(tStr || '09:30:00').split(':').map(Number);
  return (h || 0) * 60 + (m || 0);
}

/**
 * Resolves the work_date in the schedule's timezone, anchoring overnight shifts
 * to the shift-start calendar date when checking in after midnight before shift_end_time.
 */
function resolveWorkDateAndLate(nowUtc, schedule) {
  const local = getLocalParts(nowUtc, schedule.timezone);
  const startMin = timeStrToMinutes(schedule.shift_start_time);
  const endMin = timeStrToMinutes(schedule.shift_end_time);
  const grace = Number(schedule.late_grace_minutes ?? 15);

  if (Number(schedule.is_overnight_shift) === 1 && local.minutesOfDay <= endMin) {
    const anchorDate = addDaysYmd(local.dateStr, -1);
    return { workDate: anchorDate, isLate: 1 };
  }
  const isLate = local.minutesOfDay > startMin + grace ? 1 : 0;
  return { workDate: local.dateStr, isLate };
}

async function getPolicyConfig(dbOrConn) {
  const [[row]] = await dbOrConn.query(`SELECT * FROM platform_work_policy_config WHERE policy_id = 1 LIMIT 1`);
  return row || {
    policy_id: 1,
    idle_threshold_minutes: 10,
    break_alert_minutes: 60,
    other_break_is_paid: 1,
    activity_retention_days: 90,
    auto_checkout_hours: 24,
    leave_year_start_month: 1,
    manual_max_entry_minutes: 480,
    manual_ack_threshold_minutes: 240,
  };
}

async function resolveEffectiveSchedule(dbOrConn, staffId, departmentId, onUtcDate = new Date()) {
  const policy = await getPolicyConfig(dbOrConn);
  const localToday = getLocalParts(onUtcDate, 'Asia/Kolkata').dateStr;

  const [[staffSched]] = await dbOrConn.query(
    `SELECT * FROM platform_staff_work_schedules
     WHERE staff_id = ? AND is_active = 1
       AND effective_from <= ?
       AND (effective_to IS NULL OR effective_to >= ?)
     ORDER BY effective_from DESC, staff_schedule_id DESC
     LIMIT 1`,
    [staffId, localToday, localToday]
  );
  if (staffSched) {
    return {
      schedule_source: 'STAFF_OVERRIDE',
      schedule_ref_id: Number(staffSched.staff_schedule_id),
      schedule_version: Number(staffSched.schedule_version || 1),
      timezone: staffSched.timezone || 'Asia/Kolkata',
      weekly_off_days: parseJsonArray(staffSched.weekly_off_days_json, ['SAT', 'SUN']),
      shift_start_time: String(staffSched.shift_start_time).slice(0, 8),
      shift_end_time: String(staffSched.shift_end_time).slice(0, 8),
      is_overnight_shift: Number(staffSched.is_overnight_shift || 0),
      late_grace_minutes: Number(staffSched.late_grace_minutes ?? 15),
      half_day_minutes: Number(staffSched.half_day_minutes ?? 240),
      full_day_minutes: Number(staffSched.full_day_minutes ?? 480),
      auto_checkout_hours: Number(policy.auto_checkout_hours ?? 24),
    };
  }

  if (departmentId) {
    const [[deptSched]] = await dbOrConn.query(
      `SELECT * FROM platform_department_work_schedules WHERE department_id = ? LIMIT 1`,
      [departmentId]
    );
    if (deptSched) {
      return {
        schedule_source: 'DEPARTMENT',
        schedule_ref_id: Number(deptSched.dept_schedule_id),
        schedule_version: Number(deptSched.schedule_version || 1),
        timezone: deptSched.timezone || 'Asia/Kolkata',
        weekly_off_days: parseJsonArray(deptSched.weekly_off_days_json, ['SAT', 'SUN']),
        shift_start_time: String(deptSched.shift_start_time).slice(0, 8),
        shift_end_time: String(deptSched.shift_end_time).slice(0, 8),
        is_overnight_shift: Number(deptSched.is_overnight_shift || 0),
        late_grace_minutes: Number(deptSched.late_grace_minutes ?? 15),
        half_day_minutes: Number(deptSched.half_day_minutes ?? 240),
        full_day_minutes: Number(deptSched.full_day_minutes ?? 480),
        auto_checkout_hours: Number(policy.auto_checkout_hours ?? 24),
      };
    }
  }

  return {
    ...DEFAULT_SCHEDULE,
    auto_checkout_hours: Number(policy.auto_checkout_hours ?? 24),
  };
}

function classifyDayMinutes(netSeconds, halfDayMinutes, fullDayMinutes) {
  const netMin = Math.floor(Math.max(0, Number(netSeconds || 0)) / 60);
  if (netMin >= Number(fullDayMinutes || 480)) return 'FULL_DAY';
  if (netMin >= Number(halfDayMinutes || 240)) return 'HALF_DAY';
  return 'BELOW_HALF_DAY';
}

function approximateIpLocation(ipAddress) {
  if (!ipAddress) return 'Unknown Network';
  const ip = String(ipAddress).trim();
  if (ip === '127.0.0.1' || ip === '::1' || ip.startsWith('10.') || ip.startsWith('192.168.') || ip.startsWith('172.16.')) {
    return 'Local / Internal Network';
  }
  return `IP Network (${ip.split('.').slice(0, 2).join('.') || ip.slice(0, 12)})`;
}

module.exports = {
  DEFAULT_SCHEDULE,
  isValidTimeZone,
  getLocalParts,
  addDaysYmd,
  resolveWorkDateAndLate,
  getPolicyConfig,
  resolveEffectiveSchedule,
  classifyDayMinutes,
  approximateIpLocation,
  parseJsonArray,
};
