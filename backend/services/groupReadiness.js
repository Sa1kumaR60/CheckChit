const { JOINED_STATUSES } = require('./communicationPolicy');

// Mutating callers hold the chit row lock, shared with invitation acceptance.
async function membershipReadiness(connection, chit) {
  const [members] = await connection.query(
    `SELECT cm.member_id, cm.assigned_month FROM chit_members cm
     JOIN users u ON u.user_id=cm.member_id
     WHERE cm.chit_id=? AND cm.status IN (${JOINED_STATUSES.map(() => '?').join(',')})
       AND u.role='MEMBER' AND u.account_status='ACTIVE'`,
    [chit.chit_id, ...JOINED_STATUSES]);
  const required = Number(chit.total_members);
  let ready = required > 0 && members.length === required;
  let message = ready ? 'All members have joined.' : `Waiting for all members to join: ${members.length} of ${required} joined. Pending invitations do not count.`;
  if (ready && chit.type === 'FIXED') {
    const [slots] = await connection.query('SELECT assigned_month, member_id, status FROM chit_member_slots WHERE chit_id=?', [chit.chit_id]);
    ready = slots.length === required && members.every(member => {
      const month = Number(member.assigned_month);
      return Number.isInteger(month) && month >= 1 && month <= required &&
        members.filter(other => Number(other.assigned_month) === month).length === 1 &&
        slots.some(slot => Number(slot.assigned_month) === month && Number(slot.member_id) === Number(member.member_id) && slot.status === 'ACCEPTED');
    });
    if (!ready) message = 'Every fixed payout position must have its own accepted member before activation.';
  }
  return { ready, joined: members.length, required, message };
}

async function requireFullMembership(connection, chit) {
  const readiness = await membershipReadiness(connection, chit);
  if (!readiness.ready) throw Object.assign(new Error(readiness.message), { status: 409 });
  return readiness;
}

module.exports = { membershipReadiness, requireFullMembership };
