import { useEffect, useRef, useState } from 'react';
import { NavLink, useLocation, useNavigate } from 'react-router-dom';
import { getAnalyticsOverview, getMyWorkTime, ingestWorkActivityEvents } from '../api/platformApi';
import { useAuth } from '../context/AuthContext';

export default function Layout({ children }) {
  const { staff, hasPermission, hasAnyPermission, signOut, signOutAll } = useAuth();
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [alerts, setAlerts] = useState({ openTickets: 0, pendingCampaigns: 0, newFeedback: 0 });
  const [activeWorkSession, setActiveWorkSession] = useState(null);
  const hadLocalInteractionRef = useRef(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const location = useLocation();
  const navigate = useNavigate();

  useEffect(() => {
    if (!hasPermission('platform.analytics.read')) return undefined;
    let active = true;
    getAnalyticsOverview({ days: 7 })
      .then((res) => {
        if (!active) return;
        setAlerts({
          openTickets: Number(res.data?.support?.open_tickets || 0),
          pendingCampaigns: Number(res.data?.communications?.pending_approval_campaigns || 0),
          newFeedback: Number(res.data?.support?.new_feedback || 0),
        });
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [hasPermission, location.pathname]);

  useEffect(() => {
    if (!hasPermission('platform.worktime.self')) return undefined;
    let active = true;
    const refresh = () => {
      getMyWorkTime()
        .then((res) => {
          if (active) setActiveWorkSession(res.data?.activeSession || null);
        })
        .catch(() => {});
    };
    refresh();
    window.addEventListener('cc-worktime-changed', refresh);
    return () => {
      active = false;
      window.removeEventListener('cc-worktime-changed', refresh);
    };
  }, [hasPermission, location.pathname]);

  useEffect(() => {
    if (!activeWorkSession || activeWorkSession.status !== 'ACTIVE') return undefined;
    const markInteraction = () => {
      if (document.visibilityState === 'visible') hadLocalInteractionRef.current = true;
    };
    window.addEventListener('pointerdown', markInteraction, { passive: true });
    window.addEventListener('keydown', markInteraction, { passive: true });
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible' && document.hasFocus() && hadLocalInteractionRef.current) {
        hadLocalInteractionRef.current = false;
        ingestWorkActivityEvents(activeWorkSession.session_id, {
          events: [
            {
              client_event_uuid: crypto.randomUUID(),
              source_type: 'COMMAND_CENTER',
              app_key: 'command_center',
              event_type: 'INTERACTION_HEARTBEAT',
            },
          ],
        }).catch(() => {});
      }
    }, 60000);
    return () => {
      window.removeEventListener('pointerdown', markInteraction);
      window.removeEventListener('keydown', markInteraction);
      window.clearInterval(timer);
    };
  }, [activeWorkSession]);

  const navGroups = [
    {
      title: 'Workspace',
      items: [
        { to: '/', label: 'Overview', show: hasPermission('platform.analytics.read'), end: true },
        { to: '/analytics', label: 'Reports & Analytics', show: hasPermission('platform.analytics.read') },
      ],
    },
    {
      title: 'Directory & Operations',
      items: [
        { to: '/users', label: 'Users', show: hasPermission('platform.users.read') },
        { to: '/organizers', label: 'Organizers', show: hasPermission('platform.organizers.read') },
        { to: '/chits', label: 'Chit Participation', show: hasPermission('platform.chits.read') },
      ],
    },
    {
      title: 'Engagement & Care',
      items: [
        {
          to: '/communications',
          label: 'Communication Center',
          badge: alerts.pendingCampaigns > 0 ? `${alerts.pendingCampaigns} pending` : null,
          show: hasAnyPermission(
            'platform.comms.send_individual',
            'platform.comms.call_log',
            'platform.campaigns.manage',
            'platform.campaigns.approve',
            'platform.campaigns.reconcile',
            'platform.workflows.manage'
          ),
        },
        {
          to: '/support',
          label: 'Support Tickets',
          badge: alerts.openTickets > 0 ? `${alerts.openTickets} open` : null,
          show: hasPermission('platform.support.read'),
        },
        {
          to: '/feedback',
          label: 'User Feedback',
          badge: alerts.newFeedback > 0 ? `${alerts.newFeedback} new` : null,
          show: hasPermission('platform.feedback.read'),
        },
      ],
    },
    {
      title: 'Organisation',
      items: [
        { to: '/departments', label: 'Departments', show: hasPermission('platform.departments.read') },
        { to: '/department-tasks', label: 'Team Tasks & SLA', show: hasPermission('platform.departments.tasks.read') },
        { to: '/department-transfers', label: 'Staff Transfers', show: hasPermission('platform.departments.transfers.read') },
        { to: '/recruitment', label: 'Hiring & Recruitment', show: hasPermission('platform.recruitment.hiring.read') },
        { to: '/staff-lifecycle', label: 'Suspensions & Exits', show: hasPermission('platform.staff.lifecycle.read') },
        { to: '/attendance', label: 'Attendance & Schedules', show: hasAnyPermission('platform.attendance.self', 'platform.attendance.read') },
        { to: '/leave', label: 'Leave & Holidays', show: hasAnyPermission('platform.leave.self', 'platform.leave.review') },
        { to: '/work-time', label: 'Work-Time & Apps', show: hasAnyPermission('platform.worktime.self', 'platform.worktime.read') },
      ],
    },
    {
      title: 'Finance',
      items: [
        { to: '/finance', label: 'Finance Overview', end: true, show: hasAnyPermission('platform.finance.read', 'platform.finance.manage') },
        { to: '/finance/budgets', label: 'Budgets & Requests', show: hasAnyPermission('platform.finance.read', 'platform.finance.budget.manage', 'platform.finance.manage') },
        { to: '/finance/expenses', label: 'Expenses & Payments', show: hasAnyPermission('platform.finance.read', 'platform.finance.expense.submit', 'platform.finance.manage') },
        { to: '/finance/income', label: 'Income & Reconciliation', show: hasAnyPermission('platform.finance.reconcile', 'platform.finance.manage') },
        { to: '/finance/settings', label: 'Settings & Risk Alerts', show: hasAnyPermission('platform.finance.read', 'platform.finance.manage') },
      ],
    },
    {
      title: 'Governance & Security',
      items: [
        { to: '/staff', label: 'Staff & RBAC', show: hasPermission('platform.staff.read') },
        { to: '/audit-logs', label: 'Audit Logs', show: hasPermission('platform.audit.read') },
        { to: '/account/security', label: 'My MFA & Sessions', show: true },
      ],
    },
  ];

  const handleLogout = async () => {
    setMenuOpen(false);
    await signOut();
    navigate('/login');
  };

  return (
    <div className="cc-shell">
      <aside className={`cc-sidebar ${sidebarOpen ? 'open' : ''}`}>
        <div className="cc-brand">
          <div className="cc-brand-badge">CC</div>
          <div>
            <div style={{ fontWeight: 700, fontSize: '0.96rem' }}>CheckChit</div>
            <div className="cc-muted" style={{ fontSize: '0.75rem' }}>
              Command Center
            </div>
          </div>
        </div>

        <nav className="cc-nav">
          {navGroups.map((group) => {
            const visible = group.items.filter((i) => i.show);
            if (visible.length === 0) return null;
            return (
              <div key={group.title}>
                <div className="cc-nav-section">{group.title}</div>
                {visible.map((item) => (
                  <NavLink
                    key={item.to}
                    to={item.to}
                    end={Boolean(item.end)}
                    onClick={() => {
                      setSidebarOpen(false);
                      setMenuOpen(false);
                    }}
                    className={({ isActive }) => `cc-nav-link ${isActive ? 'active' : ''}`}
                  >
                    <span>{item.label}</span>
                    {item.badge && <span className="cc-pill cc-pill-warning">{item.badge}</span>}
                  </NavLink>
                ))}
              </div>
            );
          })}
        </nav>

        <div className="cc-panel" style={{ padding: '12px' }}>
          <div style={{ fontSize: '0.78rem', fontWeight: 600 }}>{staff?.role_display_name || staff?.role_key}</div>
          <div className="cc-muted" style={{ fontSize: '0.74rem', marginTop: 2 }}>
            Non-financial isolation active
          </div>
        </div>
      </aside>

      <div className="cc-main-wrap">
        <header className="cc-topbar">
          <div className="cc-topbar-left">
            <button
              type="button"
              className="cc-mobile-menu-btn"
              onClick={() => setSidebarOpen((v) => !v)}
              aria-label="Toggle navigation"
            >
              Menu
            </button>
            <span className="cc-pill cc-pill-success">MFA {staff?.mfa_enabled ? 'Verified' : 'Disabled'}</span>
            {activeWorkSession && (
              <button
                type="button"
                className={`cc-pill ${activeWorkSession.status === 'ACTIVE' ? 'cc-pill-info' : 'cc-pill-warning'}`}
                onClick={() => navigate('/work-time')}
              >
                Tracking {activeWorkSession.status}: {activeWorkSession.work_category}
              </button>
            )}
            {alerts.pendingCampaigns > 0 && hasPermission('platform.campaigns.approve') && (
              <button
                type="button"
                className="cc-btn cc-btn-secondary cc-btn-sm"
                onClick={() => navigate('/communications')}
              >
                {alerts.pendingCampaigns} Campaign Approval{alerts.pendingCampaigns > 1 ? 's' : ''}
              </button>
            )}
          </div>

          <div className="cc-topbar-right" style={{ position: 'relative' }}>
            <button
              type="button"
              className="cc-btn cc-btn-secondary cc-btn-sm"
              onClick={() => setMenuOpen((v) => !v)}
            >
              <span>{staff?.name}</span>
              <span className="cc-muted">({staff?.staff_code})</span>
            </button>

            {menuOpen && (
              <div
                className="cc-panel"
                style={{
                  position: 'absolute',
                  right: 0,
                  top: 'calc(100% + 8px)',
                  minWidth: 230,
                  padding: 12,
                  zIndex: 40,
                }}
              >
                <div style={{ fontWeight: 600 }}>{staff?.name}</div>
                <div className="cc-muted" style={{ fontSize: '0.78rem', marginBottom: 10 }}>
                  {staff?.email}
                </div>
                <div className="cc-form" style={{ gap: 8 }}>
                  <button
                    type="button"
                    className="cc-btn cc-btn-secondary cc-btn-sm"
                    onClick={() => {
                      setMenuOpen(false);
                      navigate('/account/security');
                    }}
                  >
                    MFA & Session Security
                  </button>
                  <button type="button" className="cc-btn cc-btn-secondary cc-btn-sm" onClick={handleLogout}>
                    Sign Out
                  </button>
                  <button
                    type="button"
                    className="cc-btn cc-btn-danger cc-btn-sm"
                    onClick={async () => {
                      await signOutAll();
                      navigate('/login');
                    }}
                  >
                    Revoke All Sessions
                  </button>
                </div>
              </div>
            )}
          </div>
        </header>

        <main className="cc-content">{children}</main>
      </div>
    </div>
  );
}
