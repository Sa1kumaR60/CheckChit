import { useCallback, useEffect, useState } from 'react';
import {
  addCandidateInterview,
  cancelPendingMfaHire,
  createCandidate,
  createHiringRequest,
  getCandidateDetail,
  getHiringRequestDetail,
  getRolesPermissions,
  issueCandidateInvitation,
  listCandidates,
  listDepartments,
  listHiringRequests,
  listInvitations,
  ownerDecideCandidate,
  ownerDecideHiringRequest,
  revokeCandidateInvitation,
  reviseHiringRequest,
  runCandidateRetentionAnonymization,
  setCandidateLegalHold,
  submitCandidateForApproval,
  updateCandidateStage,
} from '../api/platformApi';
import StatusPill from '../components/StatusPill';
import { useAuth } from '../context/AuthContext';
import { formatDateTime, getApiError } from '../utils/format';

const COMP_BASES = ['MONTHLY', 'ANNUAL_CTC', 'HOURLY', 'PER_PROJECT'];
const EMP_TYPES = ['FULL_TIME', 'PART_TIME', 'CONTRACT', 'INTERN'];

export default function RecruitmentPage() {
  const { staff: me, hasPermission } = useAuth();
  const isOwner = me?.role_key === 'PLATFORM_OWNER';
  const canManage = hasPermission('platform.recruitment.hiring.manage');
  const canApprove = hasPermission('platform.recruitment.hiring.approve');
  const canInvite = hasPermission('platform.recruitment.invitations.manage');

  const [tab, setTab] = useState('REQUESTS'); // REQUESTS | CANDIDATES | INVITATIONS
  const [departments, setDepartments] = useState([]);
  const [roles, setRoles] = useState([]);
  const [requests, setRequests] = useState([]);
  const [selectedReq, setSelectedReq] = useState(null);
  const [candidates, setCandidates] = useState([]);
  const [selectedCand, setSelectedCand] = useState(null);
  const [invitations, setInvitations] = useState([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [banner, setBanner] = useState('');

  // Modals
  const [reqModal, setReqModal] = useState(false);
  const [reqForm, setReqForm] = useState({
    department_id: '',
    target_role_key: 'SUPPORT_AGENT',
    job_title: '',
    headcount: 1,
    compensation_basis: 'MONTHLY',
    salary_min_inr: '25000',
    salary_max_inr: '40000',
    employment_type: 'FULL_TIME',
    min_experience_years: '1',
    target_joining_date: '2027-01-15',
    responsibilities: '',
    qualifications: '',
    business_justification: '',
  });
  const [reviseModal, setReviseModal] = useState(null);
  const [reviseForm, setReviseForm] = useState({ headcount: 1, salary_max_inr: '', revision_note: '' });

  const [ownerReqModal, setOwnerReqModal] = useState(null);
  const [ownerReqForm, setOwnerReqForm] = useState({ decision: 'APPROVE', note: '', actorPassword: '', salary_max_inr: '' });

  const [candModal, setCandModal] = useState(false);
  const [candForm, setCandForm] = useState({
    hiring_request_id: '',
    full_name: '',
    email: '',
    phone: '',
    experience_years: '2',
    qualifications_summary: '',
    proposed_compensation_basis: 'MONTHLY',
    proposed_salary_inr: '30000',
    proposed_employment_type: 'FULL_TIME',
    is_rehire: false,
    rehire_justification: '',
  });

  const [intModal, setIntModal] = useState(null);
  const [intForm, setIntForm] = useState({ round_name: 'Technical Round', rating: 4, recommendation: 'HIRE', feedback_notes: '' });

  const [submitCandModal, setSubmitCandModal] = useState(null);
  const [submitCandNote, setSubmitCandNote] = useState('');

  const [ownerCandModal, setOwnerCandModal] = useState(null);
  const [ownerCandForm, setOwnerCandForm] = useState({ decision: 'APPROVE', approved_salary_inr: '', note: '', actorPassword: '' });

  const [issuedInvite, setIssuedInvite] = useState(null);

  const loadAll = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const [deptRes, reqRes, candRes, invRes, roleRes] = await Promise.all([
        listDepartments({ include_inactive: false }).catch(() => ({ data: { departments: [] } })),
        listHiringRequests(),
        listCandidates(),
        listInvitations(),
        hasPermission('platform.staff.read') ? getRolesPermissions().catch(() => ({ data: { roles: [] } })) : Promise.resolve({ data: { roles: [] } }),
      ]);
      const depts = deptRes.data.departments || [];
      setDepartments(depts);
      setRequests(reqRes.data.hiringRequests || []);
      setCandidates(candRes.data.candidates || []);
      setInvitations(invRes.data.invitations || []);
      setRoles((roleRes.data.roles || []).filter((r) => r.role_key !== 'PLATFORM_OWNER'));
      if (depts.length > 0) {
        setReqForm((p) => (p.department_id ? p : { ...p, department_id: String(me?.managed_department_id || depts[0].department_id) }));
      }
    } catch (err) {
      setError(getApiError(err, 'Unable to load recruitment workspace.'));
    } finally {
      setLoading(false);
    }
  }, [hasPermission, me?.managed_department_id]);

  useEffect(() => {
    Promise.resolve().then(() => loadAll());
  }, [loadAll]);

  const openReqDetail = async (requestId) => {
    try {
      const res = await getHiringRequestDetail(requestId);
      setSelectedReq(res.data);
    } catch (err) {
      setError(getApiError(err, 'Unable to load hiring request details.'));
    }
  };

  const openCandDetail = async (candidateId) => {
    try {
      const res = await getCandidateDetail(candidateId);
      setSelectedCand(res.data);
    } catch (err) {
      setError(getApiError(err, 'Unable to load candidate details.'));
    }
  };

  const handleCreateReq = async (e) => {
    e.preventDefault();
    setBusy(true);
    setError('');
    setBanner('');
    try {
      const res = await createHiringRequest({
        ...reqForm,
        department_id: Number(reqForm.department_id),
        headcount: Number(reqForm.headcount),
        salary_min_inr: Number(reqForm.salary_min_inr),
        salary_max_inr: Number(reqForm.salary_max_inr),
        min_experience_years: Number(reqForm.min_experience_years),
      });
      setReqModal(false);
      setBanner(`Hiring request ${res.data.hiringRequest.request_code} submitted for Owner approval.`);
      setSelectedReq(res.data);
      await loadAll();
    } catch (err) {
      setError(getApiError(err, 'Unable to submit hiring request.'));
    } finally {
      setBusy(false);
    }
  };

  const handleReviseReq = async (e) => {
    e.preventDefault();
    if (!reviseModal) return;
    setBusy(true);
    setError('');
    try {
      const res = await reviseHiringRequest(reviseModal.hiring_request_id, {
        headcount: Number(reviseForm.headcount),
        salary_max_inr: Number(reviseForm.salary_max_inr),
        revision_note: reviseForm.revision_note.trim(),
      });
      setReviseModal(null);
      setSelectedReq(res.data);
      setBanner(`Hiring request ${res.data.hiringRequest.request_code} updated (${res.data.hiringRequest.status}).`);
      await loadAll();
    } catch (err) {
      setError(getApiError(err, 'Unable to revise hiring request.'));
    } finally {
      setBusy(false);
    }
  };

  const handleOwnerReqDecision = async (e) => {
    e.preventDefault();
    if (!ownerReqModal) return;
    setBusy(true);
    setError('');
    try {
      const modifications =
        ownerReqForm.decision === 'APPROVE' && ownerReqForm.salary_max_inr && Number(ownerReqForm.salary_max_inr) !== Number(ownerReqModal.salary_max_inr)
          ? { salary_max_inr: Number(ownerReqForm.salary_max_inr) }
          : null;
      const res = await ownerDecideHiringRequest(ownerReqModal.hiring_request_id, {
        decision: ownerReqForm.decision,
        note: ownerReqForm.note.trim(),
        actorPassword: ownerReqForm.actorPassword,
        modifications,
      });
      setOwnerReqModal(null);
      setSelectedReq(res.data);
      setBanner(`Hiring request ${res.data.hiringRequest.request_code} marked ${res.data.hiringRequest.status}.`);
      await loadAll();
    } catch (err) {
      setError(getApiError(err, 'Unable to record Owner hiring decision.'));
    } finally {
      setBusy(false);
    }
  };

  const handleCreateCandidate = async (e) => {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      const res = await createCandidate(candForm.hiring_request_id, {
        ...candForm,
        experience_years: Number(candForm.experience_years),
        proposed_salary_inr: Number(candForm.proposed_salary_inr),
      });
      setCandModal(false);
      setSelectedCand(res.data);
      setTab('CANDIDATES');
      setBanner(`Candidate ${res.data.candidate.full_name} added to pipeline.`);
      await loadAll();
    } catch (err) {
      setError(getApiError(err, 'Unable to add candidate.'));
    } finally {
      setBusy(false);
    }
  };

  const handleStageChange = async (candidateId, stage) => {
    setBusy(true);
    setError('');
    try {
      const res = await updateCandidateStage(candidateId, { stage, note: `Stage updated to ${stage}` });
      setSelectedCand(res.data);
      setBanner(`Candidate moved to ${stage}.`);
      await loadAll();
    } catch (err) {
      setError(getApiError(err, 'Unable to update candidate stage.'));
    } finally {
      setBusy(false);
    }
  };

  const handleAddInterview = async (e) => {
    e.preventDefault();
    if (!intModal) return;
    setBusy(true);
    setError('');
    try {
      const res = await addCandidateInterview(intModal.candidate_id, {
        ...intForm,
        rating: Number(intForm.rating),
      });
      setIntModal(null);
      setSelectedCand(res.data);
      setBanner('Interview scorecard recorded.');
      await loadAll();
    } catch (err) {
      setError(getApiError(err, 'Unable to record interview.'));
    } finally {
      setBusy(false);
    }
  };

  const handleSubmitCandidateApproval = async (e) => {
    e.preventDefault();
    if (!submitCandModal) return;
    setBusy(true);
    setError('');
    try {
      const res = await submitCandidateForApproval(submitCandModal.candidate_id, { note: submitCandNote.trim() });
      setSubmitCandModal(null);
      setSubmitCandNote('');
      setSelectedCand(res.data);
      setBanner('Candidate submitted for final Platform Owner approval.');
      await loadAll();
    } catch (err) {
      setError(getApiError(err, 'Unable to submit candidate for Owner approval.'));
    } finally {
      setBusy(false);
    }
  };

  const handleOwnerCandDecision = async (e) => {
    e.preventDefault();
    if (!ownerCandModal) return;
    setBusy(true);
    setError('');
    try {
      const res = await ownerDecideCandidate(ownerCandModal.candidate_id, {
        decision: ownerCandForm.decision,
        approved_salary_inr: ownerCandForm.approved_salary_inr ? Number(ownerCandForm.approved_salary_inr) : undefined,
        note: ownerCandForm.note.trim(),
        actorPassword: ownerCandForm.actorPassword,
      });
      setOwnerCandModal(null);
      setSelectedCand(res.data);
      setBanner(`Candidate decision recorded (${res.data.candidate.stage}).`);
      await loadAll();
    } catch (err) {
      setError(getApiError(err, 'Unable to record Owner candidate decision.'));
    } finally {
      setBusy(false);
    }
  };

  const handleIssueInvitation = async (candidateId) => {
    setBusy(true);
    setError('');
    try {
      const res = await issueCandidateInvitation(candidateId, { expires_hours: 72 });
      setIssuedInvite(res.data);
      setBanner('One-time invitation link generated for manual secure handoff.');
      await loadAll();
      if (selectedCand?.candidate?.candidate_id === candidateId) await openCandDetail(candidateId);
    } catch (err) {
      setError(getApiError(err, 'Unable to issue invitation.'));
    } finally {
      setBusy(false);
    }
  };

  const handleRevokeInvitation = async (invitationId) => {
    const reason = window.prompt('Enter revocation reason (min 5 chars):');
    if (!reason || reason.trim().length < 5) return;
    setBusy(true);
    setError('');
    try {
      await revokeCandidateInvitation(invitationId, { reason: reason.trim(), cancel_pre_activation: false });
      setBanner('Invitation revoked.');
      await loadAll();
    } catch (err) {
      setError(getApiError(err, 'Unable to revoke invitation.'));
    } finally {
      setBusy(false);
    }
  };

  const handleToggleLegalHold = async (cand) => {
    const reason = window.prompt(`${cand.legal_hold ? 'Release' : 'Place'} legal hold reason (min 5 chars):`);
    if (!reason || reason.trim().length < 5) return;
    setBusy(true);
    try {
      await setCandidateLegalHold(cand.candidate_id, { legal_hold: !cand.legal_hold, reason: reason.trim() });
      await openCandDetail(cand.candidate_id);
      await loadAll();
    } catch (err) {
      setError(getApiError(err, 'Unable to update legal hold.'));
    } finally {
      setBusy(false);
    }
  };

  const handleRunRetention = async () => {
    setBusy(true);
    setError('');
    try {
      const res = await runCandidateRetentionAnonymization({});
      setBanner(`Retention cleanup complete: ${res.data.anonymized_count} candidate record(s) anonymized.`);
      await loadAll();
    } catch (err) {
      setError(getApiError(err, 'Unable to execute retention cleanup.'));
    } finally {
      setBusy(false);
    }
  };

  const handleCancelPendingHire = async (staffId) => {
    const reason = window.prompt('Cancellation reason (min 5 chars):');
    const actorPassword = window.prompt('Confirm Owner password:');
    if (!reason || !actorPassword) return;
    setBusy(true);
    try {
      await cancelPendingMfaHire(staffId, { reason: reason.trim(), actorPassword });
      setBanner('Pre-activation PENDING_MFA hire cancelled and reserved slot released.');
      await loadAll();
    } catch (err) {
      setError(getApiError(err, 'Unable to cancel pending hire.'));
    } finally {
      setBusy(false);
    }
  };

  const approvedRequests = requests.filter((r) => r.status === 'APPROVED' && Number(r.reserved_count) + Number(r.filled_count) < Number(r.headcount));

  return (
    <>
      <div className="cc-header-row">
        <div>
          <h1>Hiring & Recruitment Governance</h1>
          <p className="cc-muted">
            Manager hiring requests, Owner compensation approvals, interview pipelines, and single-use invitation onboarding.
          </p>
        </div>
        <div className="cc-row">
          {canManage && (
            <>
              <button type="button" className="cc-btn" onClick={() => setReqModal(true)}>
                + New Hiring Request
              </button>
              <button
                type="button"
                className="cc-btn cc-btn-secondary"
                disabled={approvedRequests.length === 0}
                onClick={() => {
                  const first = approvedRequests[0];
                  setCandForm((p) => ({
                    ...p,
                    hiring_request_id: first ? String(first.hiring_request_id) : '',
                    proposed_compensation_basis: first?.compensation_basis || 'MONTHLY',
                    proposed_salary_inr: first ? String(first.salary_min_inr) : '30000',
                    proposed_employment_type: first?.employment_type || 'FULL_TIME',
                  }));
                  setCandModal(true);
                }}
              >
                + Add Candidate
              </button>
            </>
          )}
          {isOwner && (
            <button type="button" className="cc-btn cc-btn-secondary" disabled={busy} onClick={handleRunRetention}>
              Run Retention Anonymizer
            </button>
          )}
        </div>
      </div>

      {error && <div className="cc-alert cc-alert-error">{error}</div>}
      {banner && <div className="cc-alert cc-alert-success">{banner}</div>}

      <div className="cc-tabs">
        <button type="button" className={`cc-tab ${tab === 'REQUESTS' ? 'active' : ''}`} onClick={() => setTab('REQUESTS')}>
          Hiring Requests ({requests.length})
        </button>
        <button type="button" className={`cc-tab ${tab === 'CANDIDATES' ? 'active' : ''}`} onClick={() => setTab('CANDIDATES')}>
          Candidates ({candidates.length})
        </button>
        <button type="button" className={`cc-tab ${tab === 'INVITATIONS' ? 'active' : ''}`} onClick={() => setTab('INVITATIONS')}>
          Invitations ({invitations.length})
        </button>
      </div>

      {loading ? (
        <div className="cc-empty">Loading recruitment workspace...</div>
      ) : tab === 'REQUESTS' ? (
        <div className="cc-grid cc-grid-2">
          <div className="cc-panel">
            <h3>Hiring Requests</h3>
            <div className="cc-table-wrap">
              <table className="cc-table">
                <thead>
                  <tr>
                    <th>Request</th>
                    <th>Compensation</th>
                    <th>Slots</th>
                    <th>Status</th>
                  </tr>
                </thead>
                <tbody>
                  {requests.map((r) => (
                    <tr key={r.hiring_request_id} onClick={() => openReqDetail(r.hiring_request_id)} style={{ cursor: 'pointer' }}>
                      <td>
                        <strong>{r.job_title}</strong> <span className="cc-muted">({r.request_code})</span>
                        <div className="cc-muted">{r.department_name} · {r.target_role_key} · {r.employment_type}</div>
                      </td>
                      <td>
                        {r.compensation_basis}: ₹{r.salary_min_inr} – ₹{r.salary_max_inr}
                      </td>
                      <td>
                        {r.filled_count} filled / {r.reserved_count} reserved / {r.headcount} total
                      </td>
                      <td><StatusPill value={r.status} /></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          <div className="cc-panel">
            {!selectedReq ? (
              <div className="cc-empty">Select a hiring request to inspect details, history, and approval actions.</div>
            ) : (
              <div className="cc-form">
                <div className="cc-header-row">
                  <div>
                    <h3>{selectedReq.hiringRequest.job_title}</h3>
                    <div className="cc-muted">
                      {selectedReq.hiringRequest.request_code} · {selectedReq.hiringRequest.department_name}
                    </div>
                  </div>
                  <StatusPill value={selectedReq.hiringRequest.status} />
                </div>
                <div><strong>Role:</strong> {selectedReq.hiringRequest.target_role_key} · <strong>Type:</strong> {selectedReq.hiringRequest.employment_type}</div>
                <div>
                  <strong>Compensation ({selectedReq.hiringRequest.compensation_basis}):</strong> ₹{selectedReq.hiringRequest.salary_min_inr} – ₹{selectedReq.hiringRequest.salary_max_inr}
                </div>
                <div><strong>Justification:</strong> {selectedReq.hiringRequest.business_justification}</div>
                <div className="cc-row">
                  {canManage && ['SUBMITTED', 'CHANGES_REQUESTED', 'APPROVED', 'PENDING_REAPPROVAL'].includes(selectedReq.hiringRequest.status) && (
                    <button
                      type="button"
                      className="cc-btn cc-btn-secondary cc-btn-sm"
                      onClick={() => {
                        setReviseForm({
                          headcount: selectedReq.hiringRequest.headcount,
                          salary_max_inr: String(selectedReq.hiringRequest.salary_max_inr),
                          revision_note: '',
                        });
                        setReviseModal(selectedReq.hiringRequest);
                      }}
                    >
                      Revise Requirements
                    </button>
                  )}
                  {canApprove && ['SUBMITTED', 'CHANGES_REQUESTED', 'PENDING_REAPPROVAL'].includes(selectedReq.hiringRequest.status) && (
                    <button
                      type="button"
                      className="cc-btn cc-btn-sm"
                      onClick={() => {
                        setOwnerReqForm({
                          decision: 'APPROVE',
                          note: '',
                          actorPassword: '',
                          salary_max_inr: String(selectedReq.hiringRequest.salary_max_inr),
                        });
                        setOwnerReqModal(selectedReq.hiringRequest);
                      }}
                    >
                      Owner Decision
                    </button>
                  )}
                </div>
                <h4>Immutable Request Events ({selectedReq.events.length})</h4>
                {selectedReq.events.map((ev) => (
                  <div key={ev.hiring_event_id} className="cc-alert cc-alert-info">
                    <strong>{ev.event_type}</strong> by {ev.actor_name} · {formatDateTime(ev.created_at)}
                    {ev.note && <div className="cc-muted">{ev.note}</div>}
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      ) : tab === 'CANDIDATES' ? (
        <div className="cc-grid cc-grid-2">
          <div className="cc-panel">
            <h3>Candidate Pipeline</h3>
            <div className="cc-table-wrap">
              <table className="cc-table">
                <thead>
                  <tr>
                    <th>Candidate</th>
                    <th>Proposed Comp</th>
                    <th>Stage</th>
                  </tr>
                </thead>
                <tbody>
                  {candidates.map((c) => (
                    <tr key={c.candidate_id} onClick={() => openCandDetail(c.candidate_id)} style={{ cursor: 'pointer' }}>
                      <td>
                        <strong>{c.full_name}</strong> <span className="cc-muted">({c.candidate_code})</span>
                        <div className="cc-muted">{c.job_title} · {c.email}</div>
                        {Boolean(c.is_rehire) && <span className="cc-pill cc-pill-warning">Rehire</span>}
                      </td>
                      <td>{c.proposed_compensation_basis}: ₹{c.proposed_salary_inr}</td>
                      <td><StatusPill value={c.stage} /></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          <div className="cc-panel">
            {!selectedCand ? (
              <div className="cc-empty">Select a candidate to view interviews, event history, and approval/invitation controls.</div>
            ) : (
              <div className="cc-form">
                <div className="cc-header-row">
                  <div>
                    <h3>{selectedCand.candidate.full_name}</h3>
                    <div className="cc-muted">{selectedCand.candidate.email} · {selectedCand.candidate.department_name}</div>
                  </div>
                  <StatusPill value={selectedCand.candidate.stage} />
                </div>
                <div>
                  <strong>Proposed:</strong> {selectedCand.candidate.proposed_compensation_basis} ₹{selectedCand.candidate.proposed_salary_inr} ({selectedCand.candidate.proposed_employment_type})
                </div>
                {selectedCand.candidate.owner_approved_salary_inr !== null && (
                  <div className="cc-alert cc-alert-success">
                    <strong>Owner Approved:</strong> {selectedCand.candidate.owner_approved_compensation_basis} ₹{selectedCand.candidate.owner_approved_salary_inr} · {selectedCand.candidate.owner_approved_role_key}
                  </div>
                )}
                <div className="cc-row">
                  {canManage && ['APPLIED', 'SCREENING', 'INTERVIEWING'].includes(selectedCand.candidate.stage) && (
                    <>
                      <button type="button" className="cc-btn cc-btn-secondary cc-btn-sm" onClick={() => handleStageChange(selectedCand.candidate.candidate_id, 'SHORTLISTED')}>
                        Shortlist
                      </button>
                      <button type="button" className="cc-btn cc-btn-secondary cc-btn-sm" onClick={() => setIntModal(selectedCand.candidate)}>
                        + Interview
                      </button>
                    </>
                  )}
                  {canManage && ['APPLIED', 'SCREENING', 'INTERVIEWING', 'SHORTLISTED'].includes(selectedCand.candidate.stage) && (
                    <button type="button" className="cc-btn cc-btn-sm" onClick={() => setSubmitCandModal(selectedCand.candidate)}>
                      Submit for Owner Approval
                    </button>
                  )}
                  {canApprove && selectedCand.candidate.stage === 'SUBMITTED_FOR_OWNER_APPROVAL' && (
                    <button
                      type="button"
                      className="cc-btn cc-btn-sm"
                      onClick={() => {
                        setOwnerCandForm({
                          decision: 'APPROVE',
                          approved_salary_inr: String(selectedCand.candidate.proposed_salary_inr),
                          note: '',
                          actorPassword: '',
                        });
                        setOwnerCandModal(selectedCand.candidate);
                      }}
                    >
                      Final Owner Decision
                    </button>
                  )}
                  {canInvite && ['OWNER_APPROVED', 'INVITED'].includes(selectedCand.candidate.stage) && (
                    <button type="button" className="cc-btn cc-btn-sm" disabled={busy} onClick={() => handleIssueInvitation(selectedCand.candidate.candidate_id)}>
                      Issue Invitation Link
                    </button>
                  )}
                  {canManage && (
                    <button type="button" className="cc-btn cc-btn-secondary cc-btn-sm" onClick={() => handleToggleLegalHold(selectedCand.candidate)}>
                      {selectedCand.candidate.legal_hold ? 'Release Legal Hold' : 'Place Legal Hold'}
                    </button>
                  )}
                </div>

                <h4>Interviews ({selectedCand.interviews.length})</h4>
                {selectedCand.interviews.map((iv) => (
                  <div key={iv.interview_id} className="cc-alert cc-alert-info">
                    <strong>{iv.round_name}</strong> · Rating {iv.rating}/5 · {iv.recommendation} by {iv.interviewer_name}
                    <div className="cc-muted">{iv.feedback_notes}</div>
                  </div>
                ))}

                <h4>Immutable Candidate Events ({selectedCand.events.length})</h4>
                {selectedCand.events.map((ev) => (
                  <div key={ev.candidate_event_id} className="cc-alert cc-alert-info">
                    <strong>{ev.event_type}</strong> · {formatDateTime(ev.created_at)}
                    {ev.note && <div className="cc-muted">{ev.note}</div>}
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      ) : (
        <div className="cc-panel">
          <h3>Employee Invitations (Manual Secure Handoff)</h3>
          <div className="cc-table-wrap">
            <table className="cc-table">
              <thead>
                <tr>
                  <th>Candidate</th>
                  <th>Department</th>
                  <th>Expires</th>
                  <th>Status</th>
                  <th>Actions</th>
                </tr>
              </thead>
              <tbody>
                {invitations.map((inv) => (
                  <tr key={inv.invitation_id}>
                    <td>
                      <strong>{inv.candidate_name}</strong> ({inv.email})
                      <div className="cc-muted">Channel: {inv.delivery_channel} · Stage: {inv.candidate_stage}</div>
                    </td>
                    <td>{inv.department_name}</td>
                    <td>{formatDateTime(inv.expires_at)}</td>
                    <td><StatusPill value={inv.status} /></td>
                    <td>
                      <div className="cc-row">
                        {canInvite && inv.status === 'PENDING' && (
                          <button type="button" className="cc-btn cc-btn-danger cc-btn-sm" onClick={() => handleRevokeInvitation(inv.invitation_id)}>
                            Revoke
                          </button>
                        )}
                        {isOwner && inv.status === 'ACCEPTED' && inv.candidate_stage === 'INVITED' && inv.accepted_staff_id && (
                          <button type="button" className="cc-btn cc-btn-secondary cc-btn-sm" onClick={() => handleCancelPendingHire(inv.accepted_staff_id)}>
                            Cancel Pre-MFA Hire
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {reqModal && (
        <div className="cc-modal-backdrop" role="dialog" aria-modal="true" aria-label="Create Hiring Request">
          <form className="cc-modal cc-form" onSubmit={handleCreateReq}>
            <h3>New Hiring Request</h3>
            <div className="cc-grid cc-grid-2">
              <div className="cc-field">
                <label>Department</label>
                <select className="cc-select" value={reqForm.department_id} onChange={(e) => setReqForm({ ...reqForm, department_id: e.target.value })} required>
                  {departments.map((d) => (
                    <option key={d.department_id} value={String(d.department_id)}>{d.name}</option>
                  ))}
                </select>
              </div>
              <div className="cc-field">
                <label>Target Role</label>
                <select className="cc-select" value={reqForm.target_role_key} onChange={(e) => setReqForm({ ...reqForm, target_role_key: e.target.value })}>
                  {(roles.length ? roles : [{ role_key: 'SUPPORT_AGENT', display_name: 'Support Agent' }]).map((r) => (
                    <option key={r.role_key} value={r.role_key}>{r.role_key}</option>
                  ))}
                </select>
              </div>
            </div>
            <div className="cc-grid cc-grid-2">
              <div className="cc-field">
                <label>Job Title</label>
                <input className="cc-input" value={reqForm.job_title} onChange={(e) => setReqForm({ ...reqForm, job_title: e.target.value })} required />
              </div>
              <div className="cc-field">
                <label>Headcount</label>
                <input className="cc-input" type="number" min={1} max={100} value={reqForm.headcount} onChange={(e) => setReqForm({ ...reqForm, headcount: e.target.value })} required />
              </div>
            </div>
            <div className="cc-grid cc-grid-2">
              <div className="cc-field">
                <label>Compensation Basis</label>
                <select className="cc-select" value={reqForm.compensation_basis} onChange={(e) => setReqForm({ ...reqForm, compensation_basis: e.target.value })}>
                  {COMP_BASES.map((b) => <option key={b} value={b}>{b}</option>)}
                </select>
              </div>
              <div className="cc-field">
                <label>Employment Type</label>
                <select className="cc-select" value={reqForm.employment_type} onChange={(e) => setReqForm({ ...reqForm, employment_type: e.target.value })}>
                  {EMP_TYPES.map((t) => <option key={t} value={t}>{t}</option>)}
                </select>
              </div>
            </div>
            <div className="cc-grid cc-grid-2">
              <div className="cc-field">
                <label>Min Salary (INR)</label>
                <input className="cc-input" type="number" min={0} value={reqForm.salary_min_inr} onChange={(e) => setReqForm({ ...reqForm, salary_min_inr: e.target.value })} required />
              </div>
              <div className="cc-field">
                <label>Max Salary (INR)</label>
                <input className="cc-input" type="number" min={0} value={reqForm.salary_max_inr} onChange={(e) => setReqForm({ ...reqForm, salary_max_inr: e.target.value })} required />
              </div>
            </div>
            <div className="cc-grid cc-grid-2">
              <div className="cc-field">
                <label>Min Experience (Years)</label>
                <input className="cc-input" type="number" step="0.5" min={0} value={reqForm.min_experience_years} onChange={(e) => setReqForm({ ...reqForm, min_experience_years: e.target.value })} />
              </div>
              <div className="cc-field">
                <label>Target Joining Date</label>
                <input className="cc-input" type="date" value={reqForm.target_joining_date} onChange={(e) => setReqForm({ ...reqForm, target_joining_date: e.target.value })} required />
              </div>
            </div>
            <div className="cc-field">
              <label>Responsibilities</label>
              <textarea className="cc-textarea" minLength={10} value={reqForm.responsibilities} onChange={(e) => setReqForm({ ...reqForm, responsibilities: e.target.value })} required />
            </div>
            <div className="cc-field">
              <label>Qualifications</label>
              <textarea className="cc-textarea" minLength={5} value={reqForm.qualifications} onChange={(e) => setReqForm({ ...reqForm, qualifications: e.target.value })} required />
            </div>
            <div className="cc-field">
              <label>Business Justification</label>
              <textarea className="cc-textarea" minLength={10} value={reqForm.business_justification} onChange={(e) => setReqForm({ ...reqForm, business_justification: e.target.value })} required />
            </div>
            <div className="cc-row" style={{ justifyContent: 'flex-end' }}>
              <button type="button" className="cc-btn cc-btn-secondary" onClick={() => setReqModal(false)}>Cancel</button>
              <button type="submit" className="cc-btn" disabled={busy}>Submit Request</button>
            </div>
          </form>
        </div>
      )}

      {reviseModal && (
        <div className="cc-modal-backdrop" role="dialog" aria-modal="true" aria-label="Revise Hiring Request">
          <form className="cc-modal cc-form" onSubmit={handleReviseReq}>
            <h3>Revise Hiring Request ({reviseModal.request_code})</h3>
            <div className="cc-alert cc-alert-warning">
              Significant increases to headcount or salary bounds reset an APPROVED request to PENDING_REAPPROVAL.
            </div>
            <div className="cc-field">
              <label>Headcount</label>
              <input className="cc-input" type="number" min={1} value={reviseForm.headcount} onChange={(e) => setReviseForm({ ...reviseForm, headcount: e.target.value })} required />
            </div>
            <div className="cc-field">
              <label>Max Salary (INR)</label>
              <input className="cc-input" type="number" min={0} value={reviseForm.salary_max_inr} onChange={(e) => setReviseForm({ ...reviseForm, salary_max_inr: e.target.value })} required />
            </div>
            <div className="cc-field">
              <label>Revision Note</label>
              <textarea className="cc-textarea" minLength={3} value={reviseForm.revision_note} onChange={(e) => setReviseForm({ ...reviseForm, revision_note: e.target.value })} required />
            </div>
            <div className="cc-row" style={{ justifyContent: 'flex-end' }}>
              <button type="button" className="cc-btn cc-btn-secondary" onClick={() => setReviseModal(null)}>Cancel</button>
              <button type="submit" className="cc-btn" disabled={busy}>Save Revision</button>
            </div>
          </form>
        </div>
      )}

      {ownerReqModal && (
        <div className="cc-modal-backdrop" role="dialog" aria-modal="true" aria-label="Owner Hiring Decision">
          <form className="cc-modal cc-form" onSubmit={handleOwnerReqDecision}>
            <h3>Owner Decision — {ownerReqModal.request_code}</h3>
            <div className="cc-field">
              <label>Decision</label>
              <select className="cc-select" value={ownerReqForm.decision} onChange={(e) => setOwnerReqForm({ ...ownerReqForm, decision: e.target.value })}>
                <option value="APPROVE">APPROVE</option>
                <option value="REQUEST_CHANGES">REQUEST_CHANGES</option>
                <option value="REJECT">REJECT</option>
              </select>
            </div>
            {ownerReqForm.decision === 'APPROVE' && (
              <div className="cc-field">
                <label>Approved Max Salary (Optional Modification)</label>
                <input className="cc-input" type="number" min={0} value={ownerReqForm.salary_max_inr} onChange={(e) => setOwnerReqForm({ ...ownerReqForm, salary_max_inr: e.target.value })} />
              </div>
            )}
            <div className="cc-field">
              <label>Decision Note (min 5 chars)</label>
              <textarea className="cc-textarea" minLength={5} value={ownerReqForm.note} onChange={(e) => setOwnerReqForm({ ...ownerReqForm, note: e.target.value })} required />
            </div>
            <div className="cc-field">
              <label>Your Owner Password</label>
              <input className="cc-input" type="password" value={ownerReqForm.actorPassword} onChange={(e) => setOwnerReqForm({ ...ownerReqForm, actorPassword: e.target.value })} required />
            </div>
            <div className="cc-row" style={{ justifyContent: 'flex-end' }}>
              <button type="button" className="cc-btn cc-btn-secondary" onClick={() => setOwnerReqModal(null)}>Cancel</button>
              <button type="submit" className="cc-btn" disabled={busy}>Confirm Decision</button>
            </div>
          </form>
        </div>
      )}

      {candModal && (
        <div className="cc-modal-backdrop" role="dialog" aria-modal="true" aria-label="Add Candidate">
          <form className="cc-modal cc-form" onSubmit={handleCreateCandidate}>
            <h3>Add Candidate to Approved Hiring Request</h3>
            <div className="cc-field">
              <label>Hiring Request</label>
              <select className="cc-select" value={candForm.hiring_request_id} onChange={(e) => setCandForm({ ...candForm, hiring_request_id: e.target.value })} required>
                {approvedRequests.map((r) => (
                  <option key={r.hiring_request_id} value={String(r.hiring_request_id)}>
                    {r.job_title} ({r.request_code}) · {r.compensation_basis} ₹{r.salary_min_inr}-{r.salary_max_inr}
                  </option>
                ))}
              </select>
            </div>
            <div className="cc-grid cc-grid-2">
              <div className="cc-field">
                <label>Full Name</label>
                <input className="cc-input" value={candForm.full_name} onChange={(e) => setCandForm({ ...candForm, full_name: e.target.value })} required />
              </div>
              <div className="cc-field">
                <label>Email</label>
                <input className="cc-input" type="email" value={candForm.email} onChange={(e) => setCandForm({ ...candForm, email: e.target.value })} required />
              </div>
            </div>
            <div className="cc-grid cc-grid-2">
              <div className="cc-field">
                <label>Compensation Basis</label>
                <select className="cc-select" value={candForm.proposed_compensation_basis} onChange={(e) => setCandForm({ ...candForm, proposed_compensation_basis: e.target.value })}>
                  {COMP_BASES.map((b) => <option key={b} value={b}>{b}</option>)}
                </select>
              </div>
              <div className="cc-field">
                <label>Proposed Salary (INR)</label>
                <input className="cc-input" type="number" min={0} value={candForm.proposed_salary_inr} onChange={(e) => setCandForm({ ...candForm, proposed_salary_inr: e.target.value })} required />
              </div>
            </div>
            <div className="cc-field">
              <label>Qualifications Summary</label>
              <textarea className="cc-textarea" minLength={5} value={candForm.qualifications_summary} onChange={(e) => setCandForm({ ...candForm, qualifications_summary: e.target.value })} required />
            </div>
            <div className="cc-row" style={{ justifyContent: 'flex-end' }}>
              <button type="button" className="cc-btn cc-btn-secondary" onClick={() => setCandModal(false)}>Cancel</button>
              <button type="submit" className="cc-btn" disabled={busy}>Add Candidate</button>
            </div>
          </form>
        </div>
      )}

      {intModal && (
        <div className="cc-modal-backdrop" role="dialog" aria-modal="true" aria-label="Record Interview">
          <form className="cc-modal cc-form" onSubmit={handleAddInterview}>
            <h3>Interview Scorecard — {intModal.full_name}</h3>
            <div className="cc-field">
              <label>Round</label>
              <input className="cc-input" value={intForm.round_name} onChange={(e) => setIntForm({ ...intForm, round_name: e.target.value })} required />
            </div>
            <div className="cc-grid cc-grid-2">
              <div className="cc-field">
                <label>Rating (1-5)</label>
                <input className="cc-input" type="number" min={1} max={5} value={intForm.rating} onChange={(e) => setIntForm({ ...intForm, rating: e.target.value })} required />
              </div>
              <div className="cc-field">
                <label>Recommendation</label>
                <select className="cc-select" value={intForm.recommendation} onChange={(e) => setIntForm({ ...intForm, recommendation: e.target.value })}>
                  <option value="STRONG_HIRE">STRONG_HIRE</option>
                  <option value="HIRE">HIRE</option>
                  <option value="HOLD">HOLD</option>
                  <option value="NO_HIRE">NO_HIRE</option>
                </select>
              </div>
            </div>
            <div className="cc-field">
              <label>Feedback Notes</label>
              <textarea className="cc-textarea" minLength={5} value={intForm.feedback_notes} onChange={(e) => setIntForm({ ...intForm, feedback_notes: e.target.value })} required />
            </div>
            <div className="cc-row" style={{ justifyContent: 'flex-end' }}>
              <button type="button" className="cc-btn cc-btn-secondary" onClick={() => setIntModal(null)}>Cancel</button>
              <button type="submit" className="cc-btn" disabled={busy}>Save Interview</button>
            </div>
          </form>
        </div>
      )}

      {submitCandModal && (
        <div className="cc-modal-backdrop" role="dialog" aria-modal="true" aria-label="Submit Candidate For Approval">
          <form className="cc-modal cc-form" onSubmit={handleSubmitCandidateApproval}>
            <h3>Submit {submitCandModal.full_name} for Final Owner Approval</h3>
            <div className="cc-field">
              <label>Selection & Salary Justification</label>
              <textarea className="cc-textarea" minLength={5} value={submitCandNote} onChange={(e) => setSubmitCandNote(e.target.value)} required />
            </div>
            <div className="cc-row" style={{ justifyContent: 'flex-end' }}>
              <button type="button" className="cc-btn cc-btn-secondary" onClick={() => setSubmitCandModal(null)}>Cancel</button>
              <button type="submit" className="cc-btn" disabled={busy}>Submit for Approval</button>
            </div>
          </form>
        </div>
      )}

      {ownerCandModal && (
        <div className="cc-modal-backdrop" role="dialog" aria-modal="true" aria-label="Owner Candidate Decision">
          <form className="cc-modal cc-form" onSubmit={handleOwnerCandDecision}>
            <h3>Final Owner Decision — {ownerCandModal.full_name}</h3>
            <div className="cc-field">
              <label>Decision</label>
              <select className="cc-select" value={ownerCandForm.decision} onChange={(e) => setOwnerCandForm({ ...ownerCandForm, decision: e.target.value })}>
                <option value="APPROVE">APPROVE (Reserves Headcount)</option>
                <option value="REJECT">REJECT</option>
              </select>
            </div>
            {ownerCandForm.decision === 'APPROVE' && (
              <div className="cc-field">
                <label>Final Approved Salary ({ownerCandModal.proposed_compensation_basis})</label>
                <input className="cc-input" type="number" min={0} value={ownerCandForm.approved_salary_inr} onChange={(e) => setOwnerCandForm({ ...ownerCandForm, approved_salary_inr: e.target.value })} required />
              </div>
            )}
            <div className="cc-field">
              <label>Decision Note</label>
              <textarea className="cc-textarea" minLength={5} value={ownerCandForm.note} onChange={(e) => setOwnerCandForm({ ...ownerCandForm, note: e.target.value })} required />
            </div>
            <div className="cc-field">
              <label>Your Owner Password</label>
              <input className="cc-input" type="password" value={ownerCandForm.actorPassword} onChange={(e) => setOwnerCandForm({ ...ownerCandForm, actorPassword: e.target.value })} required />
            </div>
            <div className="cc-row" style={{ justifyContent: 'flex-end' }}>
              <button type="button" className="cc-btn cc-btn-secondary" onClick={() => setOwnerCandModal(null)}>Cancel</button>
              <button type="submit" className="cc-btn" disabled={busy}>Confirm Final Decision</button>
            </div>
          </form>
        </div>
      )}

      {issuedInvite && (
        <div className="cc-modal-backdrop" role="dialog" aria-modal="true" aria-label="One-Time Employee Invitation Link">
          <div className="cc-modal cc-form">
            <h3>One-Time Employee Invitation Link (Manual Handoff)</h3>
            <div className="cc-alert cc-alert-warning">
              External email is not configured. Copy this link now — it will not be displayed again.
            </div>
            <div className="cc-code-box" style={{ wordBreak: 'break-all' }}>
              {`${window.location.origin}${issuedInvite.invitationFragmentPath}`}
            </div>
            <div className="cc-muted">Expires: {formatDateTime(issuedInvite.expires_at)}</div>
            <div className="cc-row" style={{ justifyContent: 'flex-end' }}>
              <button type="button" className="cc-btn" onClick={() => setIssuedInvite(null)}>Done</button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
