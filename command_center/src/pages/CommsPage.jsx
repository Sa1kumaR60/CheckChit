import { useCallback, useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import {
  approveCampaign,
  cancelCampaign,
  createCallLog,
  createCampaign,
  createTemplate,
  createWorkflow,
  dispatchCampaign,
  estimateCampaign,
  getChannelReadiness,
  listCallLogs,
  listCampaignRecipients,
  listCampaigns,
  listOutreachLogs,
  listTemplates,
  listWorkflows,
  reconcileCampaignLookup,
  rejectCampaign,
  resolveCampaignRecipient,
  sendIndividualMessage,
  submitCampaign,
  toggleWorkflow,
} from '../api/platformApi';

const DELIVERY_OUTCOME_LABELS = {
  NOT_STARTED: 'Not yet dispatched',
  IN_PROGRESS: 'Dispatch worker running',
  CANCELLED: 'Campaign cancelled',
  RECONCILIATION_REQUIRED: 'Processing complete — unresolved deliveries require reconciliation',
  COMPLETED_WITH_FAILURES: 'Processing complete — delivery failures recorded',
  PROCESSED_NO_ELIGIBLE_RECIPIENTS: 'Processing complete — no eligible active recipients (all skipped)',
  HANDED_OFF_AWAITING_DELIVERY: 'Processing complete — handed off / accepted (delivery confirmation pending)',
  MIXED_CONFIRMED_AND_ACCEPTED: 'Processing complete — partial confirmed delivered, others accepted',
  CONFIRMED_DELIVERED: 'Confirmed delivered to recipients',
};
import PermissionGate from '../components/PermissionGate';
import StatusPill from '../components/StatusPill';
import { useAuth } from '../context/AuthContext';
import { formatDateTime, getApiError } from '../utils/format';

export default function CommsPage() {
  const { staff, hasPermission, hasAnyPermission } = useAuth();
  const [searchParams] = useSearchParams();

  const canSendIndividual = hasPermission('platform.comms.send_individual');
  const canCallLog = hasPermission('platform.comms.call_log');
  const canManageCampaigns = hasPermission('platform.campaigns.manage');
  const canApproveCampaigns = hasPermission('platform.campaigns.approve');
  const canReconcileCampaigns = hasPermission('platform.campaigns.reconcile');
  const canWorkflows = hasAnyPermission('platform.workflows.manage', 'platform.campaigns.approve');

  const availableTabs = useMemo(() => {
    const list = [];
    if (canSendIndividual) list.push({ key: 'outreach', label: 'Direct Outreach' });
    if (canCallLog) list.push({ key: 'calls', label: 'Phone Call Logs' });
    if (canSendIndividual || canManageCampaigns || canApproveCampaigns || canWorkflows) {
      list.push({ key: 'templates', label: 'Templates' });
    }
    if (canManageCampaigns || canApproveCampaigns || canReconcileCampaigns) {
      list.push({ key: 'campaigns', label: 'Campaigns & 4-Eyes' });
    }
    if (canWorkflows) list.push({ key: 'workflows', label: 'Automation Rules' });
    return list;
  }, [canSendIndividual, canCallLog, canManageCampaigns, canApproveCampaigns, canReconcileCampaigns, canWorkflows]);

  const requestedTab = searchParams.get('tab');
  const prefillUserId = searchParams.get('userId') || '';
  const [tab, setTab] = useState(
    availableTabs.some((t) => t.key === requestedTab) ? requestedTab : availableTabs[0]?.key || 'campaigns'
  );

  const [channels, setChannels] = useState({});
  const [templates, setTemplates] = useState([]);
  const [outreachLogs, setOutreachLogs] = useState([]);
  const [callLogs, setCallLogs] = useState([]);
  const [campaigns, setCampaigns] = useState([]);
  const [workflows, setWorkflows] = useState([]);
  const [error, setError] = useState('');
  const [banner, setBanner] = useState('');
  const [busy, setBusy] = useState(false);

  // Forms
  const [msgForm, setMsgForm] = useState({
    user_id: prefillUserId,
    channel: 'IN_APP',
    template_id: '',
    subject: '',
    message: '',
    reason: '',
  });

  const [callForm, setCallForm] = useState({
    user_id: prefillUserId,
    direction: 'OUTBOUND',
    outcome: 'CONNECTED',
    duration_seconds: 120,
    reason: '',
    notes: '',
  });

  const [tplForm, setTplForm] = useState({
    name: '',
    template_key: '',
    channel: 'IN_APP',
    subject: '',
    body_template: '',
  });

  const [campForm, setCampForm] = useState({
    title: '',
    channel: 'IN_APP',
    template_id: '',
    subject: '',
    body_text: '',
    role: '',
    verification_status: '',
    kyc_status: '',
    account_status: 'ACTIVE',
  });

  const [wfForm, setWfForm] = useState({
    name: '',
    event_key: 'KYC_STALLED',
    channel: 'IN_APP',
    template_id: '',
    delay_minutes: 0,
  });

  const [rejectModal, setRejectModal] = useState(null);
  const [rejectReason, setRejectReason] = useState('');
  const [reconcileCampaignId, setReconcileCampaignId] = useState(null);
  const [reconcileData, setReconcileData] = useState(null);
  const [reconcileFilter, setReconcileFilter] = useState('ALL');
  const [reconcileLoading, setReconcileLoading] = useState(false);
  const [reconcileBanner, setReconcileBanner] = useState('');
  const [reconcileError, setReconcileError] = useState('');
  const [resolvingUser, setResolvingUser] = useState(null);
  const [resolveForm, setResolveForm] = useState({
    resolution_status: 'FAILED',
    provider_reference: '',
    reason: '',
  });

  const loadAll = useCallback(async () => {
    setError('');
    try {
      const chRes = await getChannelReadiness();
      setChannels(chRes.data.channels || {});
      const jobs = [];
      if (canSendIndividual || canManageCampaigns || canApproveCampaigns || canWorkflows) {
        jobs.push(listTemplates().then((r) => setTemplates(r.data.templates || [])));
      }
      if (canSendIndividual) {
        jobs.push(listOutreachLogs().then((r) => setOutreachLogs(r.data.outreachLogs || r.data.logs || [])));
      }
      if (canCallLog) {
        jobs.push(listCallLogs().then((r) => setCallLogs(r.data.callLogs || [])));
      }
      if (canManageCampaigns || canApproveCampaigns || canReconcileCampaigns) {
        jobs.push(listCampaigns().then((r) => setCampaigns(r.data.campaigns || [])));
      }
      if (canWorkflows) {
        jobs.push(listWorkflows().then((r) => setWorkflows(r.data.rules || [])));
      }
      await Promise.all(jobs);
    } catch (err) {
      setError(getApiError(err, 'Unable to load Communication Center data.'));
    }
  }, [canSendIndividual, canCallLog, canManageCampaigns, canApproveCampaigns, canReconcileCampaigns, canWorkflows]);

  useEffect(() => {
    let active = true;
    getChannelReadiness()
      .then((chRes) => {
        if (!active) return;
        setChannels(chRes.data.channels || {});
        const jobs = [];
        if (canSendIndividual || canManageCampaigns || canApproveCampaigns || canWorkflows) {
          jobs.push(listTemplates().then((r) => active && setTemplates(r.data.templates || [])));
        }
        if (canSendIndividual) {
          jobs.push(
            listOutreachLogs().then((r) => active && setOutreachLogs(r.data.outreachLogs || r.data.logs || []))
          );
        }
        if (canCallLog) {
          jobs.push(listCallLogs().then((r) => active && setCallLogs(r.data.callLogs || [])));
        }
        if (canManageCampaigns || canApproveCampaigns || canReconcileCampaigns) {
          jobs.push(listCampaigns().then((r) => active && setCampaigns(r.data.campaigns || [])));
        }
        if (canWorkflows) {
          jobs.push(listWorkflows().then((r) => active && setWorkflows(r.data.rules || [])));
        }
        return Promise.all(jobs);
      })
      .catch((err) => {
        if (active) setError(getApiError(err, 'Unable to load Communication Center data.'));
      });
    return () => {
      active = false;
    };
  }, [canSendIndividual, canCallLog, canManageCampaigns, canApproveCampaigns, canReconcileCampaigns, canWorkflows]);

  const handleSendIndividual = async (e) => {
    e.preventDefault();
    setBusy(true);
    setError('');
    setBanner('');
    try {
      const res = await sendIndividualMessage(Number(msgForm.user_id), {
        channel: msgForm.channel,
        template_id: msgForm.template_id ? Number(msgForm.template_id) : undefined,
        subject: msgForm.subject || undefined,
        message: msgForm.message || undefined,
        reason: msgForm.reason.trim(),
      });
      setBanner(`Outreach recorded with status: ${res.data.outreach.status}`);
      setMsgForm({ ...msgForm, message: '', reason: '', subject: '' });
      await loadAll();
    } catch (err) {
      setError(getApiError(err, 'Unable to send individual outreach.'));
    } finally {
      setBusy(false);
    }
  };

  const handleCreateCallLog = async (e) => {
    e.preventDefault();
    setBusy(true);
    setError('');
    setBanner('');
    try {
      await createCallLog(Number(callForm.user_id), {
        direction: callForm.direction,
        outcome: callForm.outcome,
        duration_seconds: Number(callForm.duration_seconds) || 0,
        reason: callForm.reason.trim(),
        notes: callForm.notes.trim() || undefined,
      });
      setBanner('Phone call interaction logged to audit trail.');
      setCallForm({ ...callForm, reason: '', notes: '' });
      await loadAll();
    } catch (err) {
      setError(getApiError(err, 'Unable to record call log.'));
    } finally {
      setBusy(false);
    }
  };

  const handleCreateTemplate = async (e) => {
    e.preventDefault();
    setBusy(true);
    setError('');
    setBanner('');
    try {
      await createTemplate({
        name: tplForm.name.trim(),
        template_key: tplForm.template_key.trim() || undefined,
        channel: tplForm.channel,
        subject: tplForm.subject.trim() || undefined,
        body_template: tplForm.body_template.trim(),
      });
      setBanner('Non-financial communication template saved.');
      setTplForm({ name: '', template_key: '', channel: 'IN_APP', subject: '', body_template: '' });
      await loadAll();
    } catch (err) {
      setError(getApiError(err, 'Unable to save template.'));
    } finally {
      setBusy(false);
    }
  };

  const handleCreateCampaign = async (e) => {
    e.preventDefault();
    setBusy(true);
    setError('');
    setBanner('');
    try {
      const audience_filter = {};
      if (campForm.role) audience_filter.role = campForm.role;
      if (campForm.verification_status) audience_filter.verification_status = campForm.verification_status;
      if (campForm.kyc_status) audience_filter.kyc_status = campForm.kyc_status;
      if (campForm.account_status) audience_filter.account_status = campForm.account_status;

      const res = await createCampaign({
        title: campForm.title.trim(),
        channel: campForm.channel,
        template_id: campForm.template_id ? Number(campForm.template_id) : undefined,
        subject: campForm.subject.trim() || undefined,
        body_text: campForm.body_text.trim() || undefined,
        audience_filter,
      });
      setBanner(`Draft campaign created (estimated audience: ${res.data.campaign.estimated_recipient_count} accounts).`);
      setCampForm({
        title: '',
        channel: 'IN_APP',
        template_id: '',
        subject: '',
        body_text: '',
        role: '',
        verification_status: '',
        kyc_status: '',
        account_status: 'ACTIVE',
      });
      await loadAll();
    } catch (err) {
      setError(getApiError(err, 'Unable to create campaign draft.'));
    } finally {
      setBusy(false);
    }
  };

  const handleCampaignAction = async (actionFn, successMsgOrFn) => {
    setBusy(true);
    setError('');
    setBanner('');
    try {
      const res = await actionFn();
      const msg = typeof successMsgOrFn === 'function' ? successMsgOrFn(res?.data) : successMsgOrFn;
      setBanner(msg);
      await loadAll();
    } catch (err) {
      setError(getApiError(err, 'Campaign action failed.'));
    } finally {
      setBusy(false);
    }
  };

  const loadReconcileRecipients = useCallback(async (campaignId, filterValue = reconcileFilter) => {
    if (!campaignId) return;
    setReconcileLoading(true);
    setReconcileError('');
    try {
      const res = await listCampaignRecipients(campaignId, { filter: filterValue });
      setReconcileData(res.data);
    } catch (err) {
      setReconcileError(getApiError(err, 'Unable to load campaign delivery details.'));
    } finally {
      setReconcileLoading(false);
    }
  }, [reconcileFilter]);

  const openReconcileModal = async (campaignId) => {
    setReconcileCampaignId(campaignId);
    setReconcileFilter('ALL');
    setReconcileBanner('');
    setReconcileError('');
    setResolvingUser(null);
    await loadReconcileRecipients(campaignId, 'ALL');
  };

  const handleLookupReconcile = async () => {
    if (!reconcileCampaignId) return;
    setBusy(true);
    setReconcileError('');
    setReconcileBanner('');
    try {
      const res = await reconcileCampaignLookup(reconcileCampaignId);
      const d = res.data;
      if (!d.providerLookupSupported) {
        setReconcileBanner(
          `Checked ${d.checked || 0} unresolved row(s): configured ${d.campaign?.channel || 'channel'} adapter does not support status lookup. Verify upstream logs by idempotency key and use Manual Resolve below.`
        );
      } else {
        setReconcileBanner(
          `Provider lookup checked ${d.checked} recipient(s): ${d.resolvedCount} confirmed sent/accepted/delivered, ${d.confirmedFailedCount} confirmed failed/not found (no duplicate messages sent).`
        );
      }
      await Promise.all([loadReconcileRecipients(reconcileCampaignId, reconcileFilter), loadAll()]);
    } catch (err) {
      setReconcileError(getApiError(err, 'Provider status lookup failed.'));
    } finally {
      setBusy(false);
    }
  };

  const handleResolveSubmit = async (e) => {
    e.preventDefault();
    if (!reconcileCampaignId || !resolvingUser) return;
    setBusy(true);
    setReconcileError('');
    setReconcileBanner('');
    try {
      await resolveCampaignRecipient(reconcileCampaignId, resolvingUser.user_id, {
        resolution_status: resolveForm.resolution_status,
        provider_reference: resolveForm.provider_reference.trim() || undefined,
        reason: resolveForm.reason.trim(),
      });
      setResolvingUser(null);
      setResolveForm({ resolution_status: 'FAILED', provider_reference: '', reason: '' });
      setReconcileBanner(`Reconciliation recorded for user #${resolvingUser.user_id}.`);
      await Promise.all([loadReconcileRecipients(reconcileCampaignId, reconcileFilter), loadAll()]);
    } catch (err) {
      setReconcileError(getApiError(err, 'Unable to record manual reconciliation.'));
    } finally {
      setBusy(false);
    }
  };

  const handleRejectSubmit = async (e) => {
    e.preventDefault();
    if (!rejectModal) return;
    await handleCampaignAction(
      () => rejectCampaign(rejectModal, { reason: rejectReason.trim() }),
      `Campaign #${rejectModal} rejected.`
    );
    setRejectModal(null);
    setRejectReason('');
  };

  const handleCreateWorkflow = async (e) => {
    e.preventDefault();
    setBusy(true);
    setError('');
    setBanner('');
    try {
      await createWorkflow({
        name: wfForm.name.trim(),
        event_key: wfForm.event_key,
        channel: wfForm.channel,
        template_id: Number(wfForm.template_id),
        delay_minutes: Number(wfForm.delay_minutes) || 0,
      });
      setBanner('Automation rule created (disabled by default pending review).');
      setWfForm({ name: '', event_key: 'KYC_STALLED', channel: 'IN_APP', template_id: '', delay_minutes: 0 });
      await loadAll();
    } catch (err) {
      setError(getApiError(err, 'Unable to create workflow rule.'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <div className="cc-header-row">
        <div>
          <h1>Communication Center</h1>
          <p className="cc-muted">
            Non-financial customer outreach, templates, call logging, 4-eyes approved campaigns, and automation rules.
          </p>
        </div>
      </div>

      <div className="cc-panel">
        <div className="cc-header-row">
          <strong>Delivery Channel Readiness</strong>
          <div className="cc-row">
            {Object.entries(channels).map(([ch, info]) => (
              <span key={ch} className="cc-row" style={{ gap: 6 }}>
                <span className="cc-muted">{ch}:</span>
                <StatusPill value={info.configured ? 'ACTIVE' : 'UNCONFIGURED'} />
              </span>
            ))}
          </div>
        </div>
      </div>

      {error && <div className="cc-alert cc-alert-error">{error}</div>}
      {banner && <div className="cc-alert cc-alert-success">{banner}</div>}

      <div className="cc-tabs">
        {availableTabs.map((item) => (
          <button
            key={item.key}
            type="button"
            className={`cc-tab ${tab === item.key ? 'active' : ''}`}
            onClick={() => setTab(item.key)}
          >
            {item.label}
          </button>
        ))}
      </div>

      {tab === 'outreach' && canSendIndividual && (
        <div className="cc-grid cc-grid-2">
          <form className="cc-panel cc-form" onSubmit={handleSendIndividual}>
            <h3>Send Direct Individual Message</h3>
            <div className="cc-grid cc-grid-2">
              <div className="cc-field">
                <label>Target User ID</label>
                <input
                  className="cc-input"
                  type="number"
                  value={msgForm.user_id}
                  onChange={(e) => setMsgForm({ ...msgForm, user_id: e.target.value })}
                  required
                />
              </div>
              <div className="cc-field">
                <label>Channel</label>
                <select
                  className="cc-select"
                  value={msgForm.channel}
                  onChange={(e) => setMsgForm({ ...msgForm, channel: e.target.value })}
                >
                  <option value="IN_APP">IN_APP</option>
                  <option value="EMAIL">EMAIL</option>
                  <option value="SMS">SMS</option>
                  <option value="WHATSAPP">WHATSAPP</option>
                </select>
              </div>
            </div>
            <div className="cc-field">
              <label>Optional Template ({msgForm.channel})</label>
              <select
                className="cc-select"
                value={msgForm.template_id}
                onChange={(e) => setMsgForm({ ...msgForm, template_id: e.target.value })}
              >
                <option value="">Write custom non-financial message</option>
                {templates
                  .filter((t) => t.channel === msgForm.channel)
                  .map((t) => (
                    <option key={t.template_id} value={t.template_id}>
                      {t.name} ({t.template_key})
                    </option>
                  ))}
              </select>
            </div>
            <div className="cc-field">
              <label>Subject (optional)</label>
              <input
                className="cc-input"
                value={msgForm.subject}
                onChange={(e) => setMsgForm({ ...msgForm, subject: e.target.value })}
              />
            </div>
            <div className="cc-field">
              <label>Message Body (no payment/balance/auction words)</label>
              <textarea
                className="cc-textarea"
                value={msgForm.message}
                onChange={(e) => setMsgForm({ ...msgForm, message: e.target.value })}
                required={!msgForm.template_id}
              />
            </div>
            <div className="cc-field">
              <label>Operational Reason (5-250 chars)</label>
              <input
                className="cc-input"
                minLength={5}
                value={msgForm.reason}
                onChange={(e) => setMsgForm({ ...msgForm, reason: e.target.value })}
                required
              />
            </div>
            <button type="submit" className="cc-btn" disabled={busy}>
              Send Direct Outreach
            </button>
          </form>

          <div className="cc-panel">
            <h3 style={{ marginBottom: 12 }}>Recent Direct Outreach History</h3>
            {outreachLogs.length === 0 ? (
              <div className="cc-empty">No outreach logs recorded yet.</div>
            ) : (
              <div className="cc-table-wrap">
                <table className="cc-table">
                  <thead>
                    <tr>
                      <th>User</th>
                      <th>Channel</th>
                      <th>Status</th>
                      <th>Preview</th>
                    </tr>
                  </thead>
                  <tbody>
                    {outreachLogs.map((log) => (
                      <tr key={log.outreach_id}>
                        <td>
                          {log.user_name} <span className="cc-muted">(#{log.user_id})</span>
                        </td>
                        <td>{log.channel}</td>
                        <td>
                          <StatusPill value={log.status} />
                          {log.failure_code && <div className="cc-muted">{log.failure_code}</div>}
                        </td>
                        <td>
                          <div>{log.message_preview}</div>
                          <div className="cc-muted">{formatDateTime(log.created_at)}</div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      )}

      {tab === 'calls' && canCallLog && (
        <div className="cc-grid cc-grid-2">
          <form className="cc-panel cc-form" onSubmit={handleCreateCallLog}>
            <h3>Log Phone Call Interaction</h3>
            <div className="cc-grid cc-grid-2">
              <div className="cc-field">
                <label>User ID</label>
                <input
                  className="cc-input"
                  type="number"
                  value={callForm.user_id}
                  onChange={(e) => setCallForm({ ...callForm, user_id: e.target.value })}
                  required
                />
              </div>
              <div className="cc-field">
                <label>Duration (seconds)</label>
                <input
                  className="cc-input"
                  type="number"
                  min={0}
                  value={callForm.duration_seconds}
                  onChange={(e) => setCallForm({ ...callForm, duration_seconds: e.target.value })}
                />
              </div>
            </div>
            <div className="cc-grid cc-grid-2">
              <div className="cc-field">
                <label>Direction</label>
                <select
                  className="cc-select"
                  value={callForm.direction}
                  onChange={(e) => setCallForm({ ...callForm, direction: e.target.value })}
                >
                  <option value="OUTBOUND">OUTBOUND</option>
                  <option value="INBOUND">INBOUND</option>
                </select>
              </div>
              <div className="cc-field">
                <label>Outcome</label>
                <select
                  className="cc-select"
                  value={callForm.outcome}
                  onChange={(e) => setCallForm({ ...callForm, outcome: e.target.value })}
                >
                  <option value="CONNECTED">CONNECTED</option>
                  <option value="NO_ANSWER">NO_ANSWER</option>
                  <option value="BUSY">BUSY</option>
                  <option value="CALLBACK_REQUESTED">CALLBACK_REQUESTED</option>
                  <option value="VOICEMAIL">VOICEMAIL</option>
                </select>
              </div>
            </div>
            <div className="cc-field">
              <label>Call Reason (5-250 chars)</label>
              <input
                className="cc-input"
                minLength={5}
                value={callForm.reason}
                onChange={(e) => setCallForm({ ...callForm, reason: e.target.value })}
                required
              />
            </div>
            <div className="cc-field">
              <label>Notes</label>
              <textarea
                className="cc-textarea"
                value={callForm.notes}
                onChange={(e) => setCallForm({ ...callForm, notes: e.target.value })}
              />
            </div>
            <button type="submit" className="cc-btn" disabled={busy}>
              Save Call Log
            </button>
          </form>

          <div className="cc-panel">
            <h3 style={{ marginBottom: 12 }}>Recent Call Logs</h3>
            {callLogs.length === 0 ? (
              <div className="cc-empty">No phone calls logged yet.</div>
            ) : (
              <div className="cc-table-wrap">
                <table className="cc-table">
                  <thead>
                    <tr>
                      <th>User</th>
                      <th>Direction / Outcome</th>
                      <th>Staff</th>
                      <th>Summary</th>
                    </tr>
                  </thead>
                  <tbody>
                    {callLogs.map((c) => (
                      <tr key={c.call_id}>
                        <td>
                          {c.user_name} <div className="cc-muted">{c.user_phone || 'Masked'}</div>
                        </td>
                        <td>
                          {c.direction} · <StatusPill value={c.outcome} /> ({c.duration_seconds}s)
                        </td>
                        <td>{c.staff_name}</td>
                        <td>
                          <div>{c.reason}</div>
                          <div className="cc-muted">{formatDateTime(c.created_at)}</div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      )}

      {tab === 'templates' && (
        <div className="cc-grid cc-grid-2">
          <PermissionGate anyOf={['platform.campaigns.manage', 'platform.workflows.manage']}>
            <form className="cc-panel cc-form" onSubmit={handleCreateTemplate}>
              <h3>Create Non-Financial Template</h3>
              <p className="cc-muted">
                Allowed variables: <code>{'{{name}}'}</code>, <code>{'{{first_name}}'}</code>, <code>{'{{role}}'}</code>,{' '}
                <code>{'{{verification_status}}'}</code>, <code>{'{{preferred_language}}'}</code>.
              </p>
              <div className="cc-grid cc-grid-2">
                <div className="cc-field">
                  <label>Template Name</label>
                  <input
                    className="cc-input"
                    value={tplForm.name}
                    onChange={(e) => setTplForm({ ...tplForm, name: e.target.value })}
                    required
                  />
                </div>
                <div className="cc-field">
                  <label>Channel</label>
                  <select
                    className="cc-select"
                    value={tplForm.channel}
                    onChange={(e) => setTplForm({ ...tplForm, channel: e.target.value })}
                  >
                    <option value="IN_APP">IN_APP</option>
                    <option value="EMAIL">EMAIL</option>
                    <option value="SMS">SMS</option>
                    <option value="WHATSAPP">WHATSAPP</option>
                  </select>
                </div>
              </div>
              <div className="cc-field">
                <label>Template Key (optional lowercase_slug)</label>
                <input
                  className="cc-input"
                  value={tplForm.template_key}
                  onChange={(e) => setTplForm({ ...tplForm, template_key: e.target.value })}
                />
              </div>
              <div className="cc-field">
                <label>Subject (optional)</label>
                <input
                  className="cc-input"
                  value={tplForm.subject}
                  onChange={(e) => setTplForm({ ...tplForm, subject: e.target.value })}
                />
              </div>
              <div className="cc-field">
                <label>Template Body</label>
                <textarea
                  className="cc-textarea"
                  value={tplForm.body_template}
                  onChange={(e) => setTplForm({ ...tplForm, body_template: e.target.value })}
                  required
                />
              </div>
              <button type="submit" className="cc-btn" disabled={busy}>
                Save Template
              </button>
            </form>
          </PermissionGate>

          <div className="cc-panel">
            <h3 style={{ marginBottom: 12 }}>Active Templates ({templates.length})</h3>
            {templates.length === 0 ? (
              <div className="cc-empty">No templates created yet.</div>
            ) : (
              <div className="cc-table-wrap">
                <table className="cc-table">
                  <thead>
                    <tr>
                      <th>Name / Key</th>
                      <th>Channel</th>
                      <th>Body</th>
                    </tr>
                  </thead>
                  <tbody>
                    {templates.map((t) => (
                      <tr key={t.template_id}>
                        <td>
                          <strong>{t.name}</strong>
                          <div className="cc-muted">
                            #{t.template_id} · <code>{t.template_key}</code>
                          </div>
                        </td>
                        <td>{t.channel}</td>
                        <td>{t.body_template}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      )}

      {tab === 'campaigns' && (canManageCampaigns || canApproveCampaigns || canReconcileCampaigns) && (
        <div className="cc-form">
          {canManageCampaigns && (
            <form className="cc-panel cc-form" onSubmit={handleCreateCampaign}>
              <h3>Create Draft Campaign (Requires Second-Person Approval)</h3>
              <div className="cc-grid cc-grid-3">
                <div className="cc-field">
                  <label>Campaign Title</label>
                  <input
                    className="cc-input"
                    value={campForm.title}
                    onChange={(e) => setCampForm({ ...campForm, title: e.target.value })}
                    required
                  />
                </div>
                <div className="cc-field">
                  <label>Channel</label>
                  <select
                    className="cc-select"
                    value={campForm.channel}
                    onChange={(e) => setCampForm({ ...campForm, channel: e.target.value })}
                  >
                    <option value="IN_APP">IN_APP</option>
                    <option value="EMAIL">EMAIL</option>
                    <option value="SMS">SMS</option>
                    <option value="WHATSAPP">WHATSAPP</option>
                  </select>
                </div>
                <div className="cc-field">
                  <label>Template (optional)</label>
                  <select
                    className="cc-select"
                    value={campForm.template_id}
                    onChange={(e) => setCampForm({ ...campForm, template_id: e.target.value })}
                  >
                    <option value="">Custom non-financial copy</option>
                    {templates
                      .filter((t) => t.channel === campForm.channel)
                      .map((t) => (
                        <option key={t.template_id} value={t.template_id}>
                          {t.name}
                        </option>
                      ))}
                  </select>
                </div>
              </div>
              <div className="cc-grid cc-grid-4">
                <div className="cc-field">
                  <label>Audience Role</label>
                  <select
                    className="cc-select"
                    value={campForm.role}
                    onChange={(e) => setCampForm({ ...campForm, role: e.target.value })}
                  >
                    <option value="">Members & Organizers</option>
                    <option value="MEMBER">MEMBER only</option>
                    <option value="ADMIN">ADMIN (Organizers) only</option>
                  </select>
                </div>
                <div className="cc-field">
                  <label>Verification Status</label>
                  <select
                    className="cc-select"
                    value={campForm.verification_status}
                    onChange={(e) => setCampForm({ ...campForm, verification_status: e.target.value })}
                  >
                    <option value="">Any</option>
                    <option value="VERIFIED">VERIFIED</option>
                    <option value="PENDING">PENDING</option>
                  </select>
                </div>
                <div className="cc-field">
                  <label>KYC Status</label>
                  <select
                    className="cc-select"
                    value={campForm.kyc_status}
                    onChange={(e) => setCampForm({ ...campForm, kyc_status: e.target.value })}
                  >
                    <option value="">Any</option>
                    <option value="NOT_STARTED">NOT_STARTED</option>
                    <option value="SUBMITTED">SUBMITTED</option>
                    <option value="VERIFIED">VERIFIED</option>
                  </select>
                </div>
                <div className="cc-field">
                  <label>Account Status</label>
                  <select
                    className="cc-select"
                    value={campForm.account_status}
                    onChange={(e) => setCampForm({ ...campForm, account_status: e.target.value })}
                  >
                    <option value="ACTIVE">ACTIVE</option>
                    <option value="SUSPENDED">SUSPENDED</option>
                  </select>
                </div>
              </div>
              <div className="cc-field">
                <label>Campaign Message Body</label>
                <textarea
                  className="cc-textarea"
                  value={campForm.body_text}
                  onChange={(e) => setCampForm({ ...campForm, body_text: e.target.value })}
                  required={!campForm.template_id}
                />
              </div>
              <button type="submit" className="cc-btn" disabled={busy}>
                Create Draft Campaign
              </button>
            </form>
          )}

          <div className="cc-panel">
            <h3 style={{ marginBottom: 12 }}>Campaigns Pipeline ({campaigns.length})</h3>
            {campaigns.length === 0 ? (
              <div className="cc-empty">No campaigns created yet.</div>
            ) : (
              <div className="cc-table-wrap">
                <table className="cc-table">
                  <thead>
                    <tr>
                      <th>Campaign</th>
                      <th>Audience & Delivery</th>
                      <th>4-Eyes Owners</th>
                      <th>Status</th>
                      <th>Lifecycle Actions</th>
                    </tr>
                  </thead>
                  <tbody>
                    {campaigns.map((c) => {
                      const isSelfCreator = Number(c.created_by_staff_id) === Number(staff?.staff_id);
                      return (
                        <tr key={c.campaign_id}>
                          <td>
                            <strong>{c.title}</strong>
                            <div className="cc-muted">
                              #{c.campaign_id} · {c.channel}
                            </div>
                          </td>
                          <td>
                            <div>Est. audience: {c.estimated_recipient_count}</div>
                            <div className="cc-muted">
                              Delivered: {c.delivered_count || 0} · Accepted: {c.accepted_count || 0} · Sent:{' '}
                              {c.sent_count || 0} · Skipped: {c.skipped_count || 0}
                            </div>
                            {((c.unresolved_count || 0) > 0 || (c.failed_count || 0) > 0 || (c.unavailable_count || 0) > 0) && (
                              <div
                                style={{
                                  marginTop: 4,
                                  fontSize: '0.8rem',
                                  fontWeight: 600,
                                  color: (c.unresolved_count || 0) > 0 ? '#f87171' : '#fbbf24',
                                }}
                              >
                                Unresolved: {c.unresolved_count || 0} · Failed:{' '}
                                {(c.failed_count || 0) + (c.unavailable_count || 0)}
                              </div>
                            )}
                          </td>
                          <td>
                            <div>Created: {c.created_by_name}</div>
                            <div className="cc-muted">
                              Approved: {c.approved_by_name || 'Pending second approver'}
                            </div>
                          </td>
                          <td>
                            <StatusPill value={c.status} />
                            <div className="cc-muted" style={{ marginTop: 4 }}>
                              {DELIVERY_OUTCOME_LABELS[c.delivery_outcome] || c.delivery_outcome || '—'}
                            </div>
                            {c.status === 'SENDING' && c.lease_expired && (
                              <div className="cc-muted" style={{ marginTop: 4 }}>
                                Interrupted (lease expired — ready to resume)
                              </div>
                            )}
                            {c.last_error_code && c.status !== 'COMPLETED' && (
                              <div className="cc-muted" style={{ marginTop: 4 }}>
                                Code: {c.last_error_code}
                              </div>
                            )}
                          </td>
                          <td>
                            <div className="cc-row">
                              {c.status === 'DRAFT' && (
                                <>
                                  <button
                                    type="button"
                                    className="cc-btn cc-btn-secondary cc-btn-sm"
                                    onClick={() =>
                                      handleCampaignAction(
                                        () => estimateCampaign(c.campaign_id),
                                        `Re-estimated campaign #${c.campaign_id}.`
                                      )
                                    }
                                  >
                                    Estimate
                                  </button>
                                  {canManageCampaigns && (
                                    <button
                                      type="button"
                                      className="cc-btn cc-btn-sm"
                                      onClick={() =>
                                        handleCampaignAction(
                                          () => submitCampaign(c.campaign_id),
                                          `Campaign #${c.campaign_id} submitted for 4-eyes approval.`
                                        )
                                      }
                                    >
                                      Submit
                                    </button>
                                  )}
                                </>
                              )}
                              {c.status === 'PENDING_APPROVAL' && canApproveCampaigns && (
                                <>
                                  {isSelfCreator ? (
                                    <span className="cc-pill cc-pill-warning">4-eyes: needs other reviewer</span>
                                  ) : (
                                    <button
                                      type="button"
                                      className="cc-btn cc-btn-success cc-btn-sm"
                                      onClick={() =>
                                        handleCampaignAction(
                                          () => approveCampaign(c.campaign_id, {}),
                                          `Campaign #${c.campaign_id} approved.`
                                        )
                                      }
                                    >
                                      Approve
                                    </button>
                                  )}
                                  <button
                                    type="button"
                                    className="cc-btn cc-btn-danger cc-btn-sm"
                                    onClick={() => setRejectModal(c.campaign_id)}
                                  >
                                    Reject
                                  </button>
                                </>
                              )}
                              {(c.status === 'APPROVED' ||
                                c.status === 'SCHEDULED' ||
                                (c.status === 'SENDING' && c.lease_expired)) && (
                                <button
                                  type="button"
                                  className="cc-btn cc-btn-sm"
                                  onClick={() =>
                                    handleCampaignAction(
                                      () => dispatchCampaign(c.campaign_id),
                                      (data) =>
                                        data?.campaign?.status === 'COMPLETED_WITH_ISSUES'
                                          ? `Campaign #${c.campaign_id} finished processing with ${data.delivery_counts?.unresolved_count || 0} unresolved and ${data.delivery_counts?.failed_count || 0} failed recipient(s) — open Reconcile.`
                                          : c.status === 'SENDING'
                                            ? `Campaign #${c.campaign_id} resumed (${DELIVERY_OUTCOME_LABELS[data?.delivery_outcome] || 'processing complete'}).`
                                            : `Campaign #${c.campaign_id} finished processing (${DELIVERY_OUTCOME_LABELS[data?.delivery_outcome] || 'complete'}).`
                                    )
                                  }
                                >
                                  {c.status === 'SENDING' ? 'Resume Dispatch' : 'Dispatch Now'}
                                </button>
                              )}
                              {['SENDING', 'COMPLETED', 'COMPLETED_WITH_ISSUES', 'CANCELLED'].includes(c.status) && (
                                <button
                                  type="button"
                                  className={`cc-btn cc-btn-sm ${(c.unresolved_count || 0) > 0 || c.status === 'COMPLETED_WITH_ISSUES' ? 'cc-btn-danger' : 'cc-btn-secondary'}`}
                                  onClick={() => openReconcileModal(c.campaign_id)}
                                >
                                  {(c.unresolved_count || 0) > 0 || c.status === 'COMPLETED_WITH_ISSUES'
                                    ? 'Inspect & Reconcile'
                                    : 'Delivery Breakdown'}
                                </button>
                              )}
                              {['DRAFT', 'PENDING_APPROVAL', 'APPROVED', 'SCHEDULED', 'SENDING'].includes(c.status) && (
                                <button
                                  type="button"
                                  className="cc-btn cc-btn-secondary cc-btn-sm"
                                  onClick={() =>
                                    handleCampaignAction(
                                      () => cancelCampaign(c.campaign_id),
                                      `Campaign #${c.campaign_id} cancelled.`
                                    )
                                  }
                                >
                                  Cancel
                                </button>
                              )}
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      )}

      {tab === 'workflows' && canWorkflows && (
        <div className="cc-grid cc-grid-2">
          <PermissionGate permission="platform.workflows.manage">
            <form className="cc-panel cc-form" onSubmit={handleCreateWorkflow}>
              <h3>Create Event Automation Rule</h3>
              <div className="cc-field">
                <label>Rule Name</label>
                <input
                  className="cc-input"
                  value={wfForm.name}
                  onChange={(e) => setWfForm({ ...wfForm, name: e.target.value })}
                  required
                />
              </div>
              <div className="cc-grid cc-grid-2">
                <div className="cc-field">
                  <label>Lifecycle Trigger</label>
                  <select
                    className="cc-select"
                    value={wfForm.event_key}
                    onChange={(e) => setWfForm({ ...wfForm, event_key: e.target.value })}
                  >
                    <option value="KYC_STALLED">KYC_STALLED</option>
                    <option value="USER_REGISTERED">USER_REGISTERED</option>
                    <option value="KYC_VERIFIED">KYC_VERIFIED</option>
                    <option value="CHIT_INVITATION_PENDING">CHIT_INVITATION_PENDING</option>
                    <option value="SUPPORT_TICKET_OPENED">SUPPORT_TICKET_OPENED</option>
                  </select>
                </div>
                <div className="cc-field">
                  <label>Channel</label>
                  <select
                    className="cc-select"
                    value={wfForm.channel}
                    onChange={(e) => setWfForm({ ...wfForm, channel: e.target.value, template_id: '' })}
                  >
                    <option value="IN_APP">IN_APP</option>
                    <option value="EMAIL" disabled={!channels.EMAIL?.configured}>
                      EMAIL {!channels.EMAIL?.configured ? '(Provider unconfigured)' : ''}
                    </option>
                    <option value="SMS" disabled={!channels.SMS?.configured}>
                      SMS {!channels.SMS?.configured ? '(Provider unconfigured)' : ''}
                    </option>
                    <option value="WHATSAPP" disabled={!channels.WHATSAPP?.configured}>
                      WHATSAPP {!channels.WHATSAPP?.configured ? '(Provider unconfigured)' : ''}
                    </option>
                  </select>
                </div>
              </div>
              <div className="cc-grid cc-grid-2">
                <div className="cc-field">
                  <label>Template ({wfForm.channel})</label>
                  <select
                    className="cc-select"
                    value={wfForm.template_id}
                    onChange={(e) => setWfForm({ ...wfForm, template_id: e.target.value })}
                    required
                  >
                    <option value="">Select active template</option>
                    {templates
                      .filter((t) => t.channel === wfForm.channel)
                      .map((t) => (
                        <option key={t.template_id} value={t.template_id}>
                          {t.name}
                        </option>
                      ))}
                  </select>
                </div>
                <div className="cc-field">
                  <label>Delay (minutes)</label>
                  <input
                    className="cc-input"
                    type="number"
                    min={0}
                    max={10080}
                    value={wfForm.delay_minutes}
                    onChange={(e) => setWfForm({ ...wfForm, delay_minutes: e.target.value })}
                  />
                </div>
              </div>
              <button type="submit" className="cc-btn" disabled={busy}>
                Create Workflow Rule
              </button>
            </form>
          </PermissionGate>

          <div className="cc-panel">
            <h3 style={{ marginBottom: 12 }}>Automation Rules ({workflows.length})</h3>
            {workflows.length === 0 ? (
              <div className="cc-empty">No automation rules configured.</div>
            ) : (
              <div className="cc-table-wrap">
                <table className="cc-table">
                  <thead>
                    <tr>
                      <th>Rule</th>
                      <th>Trigger / Template</th>
                      <th>Status</th>
                      <th>Action</th>
                    </tr>
                  </thead>
                  <tbody>
                    {workflows.map((w) => (
                      <tr key={w.rule_id}>
                        <td>
                          <strong>{w.name}</strong>
                          <div className="cc-muted">Delay: {w.delay_minutes}m</div>
                        </td>
                        <td>
                          <code>{w.event_key}</code>
                          <div className="cc-muted">
                            {w.channel} · {w.template_name}
                          </div>
                        </td>
                        <td>
                          <StatusPill value={w.is_enabled ? 'ACTIVE' : 'DISABLED'} />
                        </td>
                        <td>
                          {w.is_enabled ? (
                            <PermissionGate permission="platform.workflows.manage">
                              <button
                                type="button"
                                className="cc-btn cc-btn-secondary cc-btn-sm"
                                onClick={() =>
                                  handleCampaignAction(
                                    () => toggleWorkflow(w.rule_id, { is_enabled: false }),
                                    `Workflow #${w.rule_id} disabled.`
                                  )
                                }
                              >
                                Disable
                              </button>
                            </PermissionGate>
                          ) : w.channel !== 'IN_APP' && !channels[w.channel]?.configured ? (
                            <span className="cc-pill cc-pill-warning">Provider unconfigured</span>
                          ) : canApproveCampaigns || staff?.role_key === 'PLATFORM_OWNER' ? (
                            <button
                              type="button"
                              className="cc-btn cc-btn-success cc-btn-sm"
                              onClick={() =>
                                handleCampaignAction(
                                  () => toggleWorkflow(w.rule_id, { is_enabled: true }),
                                  `Workflow #${w.rule_id} enabled.`
                                )
                              }
                            >
                              Enable
                            </button>
                          ) : (
                            <span className="cc-pill cc-pill-warning">Requires approver</span>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      )}

      {reconcileCampaignId && (
        <div
          className="cc-modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-label="Campaign Delivery Breakdown and Reconciliation"
        >
          <div className="cc-modal" style={{ maxWidth: 920, width: '95vw', maxHeight: '88vh', overflowY: 'auto' }}>
            <div className="cc-header-row" style={{ marginBottom: 12 }}>
              <div>
                <h3 style={{ margin: 0 }}>
                  Campaign #{reconcileCampaignId} — {reconcileData?.campaign?.title || 'Delivery Breakdown'}
                </h3>
                <div className="cc-row" style={{ marginTop: 6, gap: 8 }}>
                  {reconcileData?.campaign && <StatusPill value={reconcileData.campaign.status} />}
                  <span className="cc-muted">
                    {DELIVERY_OUTCOME_LABELS[reconcileData?.delivery_outcome] || reconcileData?.delivery_outcome || ''}
                  </span>
                </div>
              </div>
              <button
                type="button"
                className="cc-btn cc-btn-secondary cc-btn-sm"
                onClick={() => {
                  setReconcileCampaignId(null);
                  setResolvingUser(null);
                }}
              >
                Close
              </button>
            </div>

            {reconcileData?.delivery_counts && (
              <div className="cc-grid cc-grid-4" style={{ marginBottom: 12 }}>
                <div className="cc-panel" style={{ padding: 10 }}>
                  <div className="cc-muted">Unresolved</div>
                  <strong style={{ color: reconcileData.delivery_counts.unresolved_count > 0 ? '#f87171' : undefined }}>
                    {reconcileData.delivery_counts.unresolved_count}
                  </strong>
                </div>
                <div className="cc-panel" style={{ padding: 10 }}>
                  <div className="cc-muted">Failed / Unavailable</div>
                  <strong style={{ color: (reconcileData.delivery_counts.failed_count + reconcileData.delivery_counts.unavailable_count) > 0 ? '#fbbf24' : undefined }}>
                    {reconcileData.delivery_counts.failed_count + reconcileData.delivery_counts.unavailable_count}
                  </strong>
                </div>
                <div className="cc-panel" style={{ padding: 10 }}>
                  <div className="cc-muted">Accepted / In-App Sent</div>
                  <strong>
                    {reconcileData.delivery_counts.accepted_count} / {reconcileData.delivery_counts.sent_count}
                  </strong>
                </div>
                <div className="cc-panel" style={{ padding: 10 }}>
                  <div className="cc-muted">Delivered / Skipped</div>
                  <strong>
                    {reconcileData.delivery_counts.delivered_count} / {reconcileData.delivery_counts.skipped_count}
                  </strong>
                </div>
              </div>
            )}

            <div className="cc-alert" style={{ marginBottom: 12 }}>
              <strong>Non-Duplicating Reconciliation:</strong> Recipients marked <code>UNRESOLVED</code> (
              <code>DELIVERY_UNKNOWN</code> or <code>DB_PERSIST_FAILED_AFTER_SEND</code>) may already have been
              delivered externally. Never resend blindly — run read-only provider lookup or verify upstream logs by
              idempotency key before recording a resolution.
            </div>

            {reconcileError && <div className="cc-alert cc-alert-error">{reconcileError}</div>}
            {reconcileBanner && <div className="cc-alert cc-alert-success">{reconcileBanner}</div>}

            <div className="cc-header-row" style={{ marginBottom: 12 }}>
              <div className="cc-row">
                <label className="cc-muted" htmlFor="cc-rec-filter">
                  Filter:
                </label>
                <select
                  id="cc-rec-filter"
                  className="cc-select"
                  style={{ width: 180 }}
                  value={reconcileFilter}
                  onChange={(e) => {
                    const next = e.target.value;
                    setReconcileFilter(next);
                    loadReconcileRecipients(reconcileCampaignId, next);
                  }}
                >
                  <option value="ALL">All Tracked</option>
                  <option value="UNRESOLVED">Unresolved Only</option>
                  <option value="FAILED">Failed</option>
                  <option value="DELIVERED">Delivered</option>
                  <option value="ACCEPTED">Accepted</option>
                  <option value="SENT">In-App Sent</option>
                  <option value="SKIPPED">Skipped</option>
                  <option value="UNAVAILABLE">Unavailable</option>
                </select>
              </div>
              {reconcileData?.campaign?.status !== 'SENDING' &&
                (reconcileData?.delivery_counts?.unresolved_count || 0) > 0 &&
                canReconcileCampaigns && (
                <button
                  type="button"
                  className="cc-btn cc-btn-sm"
                  disabled={busy}
                  onClick={handleLookupReconcile}
                >
                  Check Provider Status (Lookup Only)
                </button>
              )}
            </div>

            {resolvingUser && (
              <form
                className="cc-panel cc-form"
                style={{ marginBottom: 14, border: '1px solid rgba(251, 191, 36, 0.45)' }}
                onSubmit={handleResolveSubmit}
              >
                <h4 style={{ margin: '0 0 8px' }}>
                  Manual Audited Resolution — {resolvingUser.user_name} (#{resolvingUser.user_id})
                </h4>
                <div className="cc-muted" style={{ marginBottom: 8 }}>
                  Idempotency Key: <code>{resolvingUser.idempotency_key}</code> · Current:{' '}
                  <code>{resolvingUser.failure_code || resolvingUser.status}</code>
                </div>
                <div className="cc-grid cc-grid-2">
                  <div className="cc-field">
                    <label>Verified Upstream Outcome</label>
                    <select
                      className="cc-select"
                      value={resolveForm.resolution_status}
                      onChange={(e) => setResolveForm({ ...resolveForm, resolution_status: e.target.value })}
                    >
                      <option value="FAILED">FAILED (Confirmed NOT delivered upstream)</option>
                      <option value="DELIVERED">DELIVERED (Confirmed via provider receipt)</option>
                      <option value="ACCEPTED">ACCEPTED (Confirmed queued upstream)</option>
                      <option value="SENT">SENT (Confirmed dispatched upstream)</option>
                      <option value="SKIPPED">SKIPPED (Suppress manually)</option>
                    </select>
                  </div>
                  <div className="cc-field">
                    <label>
                      External Provider Reference{' '}
                      {['DELIVERED', 'ACCEPTED', 'SENT'].includes(resolveForm.resolution_status)
                        ? '(Required, min 3 chars)'
                        : '(Optional)'}
                    </label>
                    <input
                      className="cc-input"
                      value={resolveForm.provider_reference}
                      onChange={(e) => setResolveForm({ ...resolveForm, provider_reference: e.target.value })}
                      required={['DELIVERED', 'ACCEPTED', 'SENT'].includes(resolveForm.resolution_status)}
                      minLength={['DELIVERED', 'ACCEPTED', 'SENT'].includes(resolveForm.resolution_status) ? 3 : undefined}
                    />
                  </div>
                </div>
                <div className="cc-field">
                  <label>Audited Verification Reason (5-250 chars)</label>
                  <input
                    className="cc-input"
                    minLength={5}
                    maxLength={250}
                    value={resolveForm.reason}
                    onChange={(e) => setResolveForm({ ...resolveForm, reason: e.target.value })}
                    required
                  />
                </div>
                <div className="cc-row" style={{ justifyContent: 'flex-end' }}>
                  <button
                    type="button"
                    className="cc-btn cc-btn-secondary cc-btn-sm"
                    onClick={() => setResolvingUser(null)}
                  >
                    Cancel
                  </button>
                  <button type="submit" className="cc-btn cc-btn-sm" disabled={busy}>
                    Save Resolution
                  </button>
                </div>
              </form>
            )}

            {reconcileLoading ? (
              <div className="cc-empty">Loading campaign recipients...</div>
            ) : !reconcileData?.recipients?.length ? (
              <div className="cc-empty">No recipients matched this filter.</div>
            ) : (
              <div className="cc-table-wrap">
                <table className="cc-table">
                  <thead>
                    <tr>
                      <th>Recipient</th>
                      <th>Status</th>
                      <th>Idempotency Key & Provider Ref</th>
                      <th>Details / Audit</th>
                      <th>Action</th>
                    </tr>
                  </thead>
                  <tbody>
                    {reconcileData.recipients.map((r) => (
                      <tr key={r.recipient_id}>
                        <td>
                          <strong>{r.user_name}</strong>
                          <div className="cc-muted">
                            #{r.user_id} {r.user_phone ? `· ${r.user_phone}` : r.user_email ? `· ${r.user_email}` : ''}
                          </div>
                        </td>
                        <td>
                          <StatusPill value={r.effective_status} />
                          <div className="cc-muted">Attempts: {r.attempts}</div>
                        </td>
                        <td>
                          <div>
                            <code>{r.idempotency_key}</code>
                          </div>
                          <div className="cc-muted">Ref: {r.provider_reference || '—'}</div>
                        </td>
                        <td>
                          <div>{r.failure_code || (r.reconciliation_note ? 'Reconciled' : 'Clean')}</div>
                          {r.reconciliation_note && (
                            <div className="cc-muted">
                              {r.reconciled_by_name ? `${r.reconciled_by_name}: ` : ''}
                              {r.reconciliation_note}
                            </div>
                          )}
                        </td>
                        <td>
                          {(r.is_unresolved || r.status === 'FAILED' || r.status === 'UNAVAILABLE') &&
                          reconcileData?.campaign?.status !== 'SENDING' &&
                          canReconcileCampaigns ? (
                            <button
                              type="button"
                              className="cc-btn cc-btn-secondary cc-btn-sm"
                              onClick={() => {
                                setResolvingUser(r);
                                setResolveForm({
                                  resolution_status: 'FAILED',
                                  provider_reference: r.provider_reference || '',
                                  reason: '',
                                });
                              }}
                            >
                              Resolve
                            </button>
                          ) : (
                            <span className="cc-muted">{formatDateTime(r.updated_at)}</span>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      )}

      {rejectModal && (
        <div className="cc-modal-backdrop" role="dialog" aria-modal="true" aria-label="Reject Campaign">
          <form className="cc-modal cc-form" onSubmit={handleRejectSubmit}>
            <h3>Reject Campaign #{rejectModal}</h3>
            <div className="cc-field">
              <label>Rejection Reason (5-250 chars)</label>
              <textarea
                className="cc-textarea"
                minLength={5}
                maxLength={250}
                value={rejectReason}
                onChange={(e) => setRejectReason(e.target.value)}
                required
              />
            </div>
            <div className="cc-row" style={{ justifyContent: 'flex-end' }}>
              <button type="button" className="cc-btn cc-btn-secondary" onClick={() => setRejectModal(null)}>
                Cancel
              </button>
              <button type="submit" className="cc-btn cc-btn-danger" disabled={busy}>
                Reject Campaign
              </button>
            </div>
          </form>
        </div>
      )}
    </>
  );
}
