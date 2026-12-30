import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import Layout from './components/Layout';
import { RequireAuth, RequirePermission } from './components/RequireAuth';
import { AuthProvider, useAuth } from './context/AuthContext';
import AnalyticsPage from './pages/AnalyticsPage';
import AuditLogsPage from './pages/AuditLogsPage';
import ChitsPage from './pages/ChitsPage';
import CommsPage from './pages/CommsPage';
import DepartmentTasksPage from './pages/DepartmentTasksPage';
import DepartmentTransfersPage from './pages/DepartmentTransfersPage';
import DepartmentsPage from './pages/DepartmentsPage';
import FeedbackPage from './pages/FeedbackPage';
import FinanceBudgetsPage from './pages/FinanceBudgetsPage';
import FinanceExpensesPage from './pages/FinanceExpensesPage';
import FinanceIncomePage from './pages/FinanceIncomePage';
import FinanceOverviewPage from './pages/FinanceOverviewPage';
import FinanceSettingsPage from './pages/FinanceSettingsPage';
import LoginPage from './pages/LoginPage';
import OrganizersPage from './pages/OrganizersPage';
import OverviewPage from './pages/OverviewPage';
import AcceptInvitationPage from './pages/AcceptInvitationPage';
import AttendancePage from './pages/AttendancePage';
import LeavePage from './pages/LeavePage';
import RecruitmentPage from './pages/RecruitmentPage';
import SecurityAccountPage from './pages/SecurityAccountPage';
import StaffLifecyclePage from './pages/StaffLifecyclePage';
import StaffPage from './pages/StaffPage';
import SupportPage from './pages/SupportPage';
import UsersPage from './pages/UsersPage';
import WorkTimePage from './pages/WorkTimePage';

function DefaultLandingRedirect() {
  const { hasPermission } = useAuth();
  if (hasPermission('platform.analytics.read')) return <OverviewPage />;
  if (hasPermission('platform.support.read')) return <Navigate to="/support" replace />;
  if (hasPermission('platform.users.read')) return <Navigate to="/users" replace />;
  if (
    hasPermission('platform.comms.send_individual') ||
    hasPermission('platform.comms.call_log') ||
    hasPermission('platform.campaigns.manage') ||
    hasPermission('platform.campaigns.approve') ||
    hasPermission('platform.campaigns.reconcile') ||
    hasPermission('platform.workflows.manage')
  ) {
    return <Navigate to="/communications" replace />;
  }
  return <Navigate to="/account/security" replace />;
}

export default function App() {
  return (
    <AuthProvider>
      <BrowserRouter>
        <Routes>
          <Route path="/login" element={<LoginPage />} />
          <Route path="/accept-invitation" element={<AcceptInvitationPage />} />
          <Route
            path="/*"
            element={
              <RequireAuth>
                <Layout>
                  <Routes>
                    <Route path="/" element={<DefaultLandingRedirect />} />
                    <Route
                      path="/analytics"
                      element={
                        <RequirePermission anyOf={['platform.analytics.read']}>
                          <AnalyticsPage />
                        </RequirePermission>
                      }
                    />
                    <Route
                      path="/users"
                      element={
                        <RequirePermission anyOf={['platform.users.read']}>
                          <UsersPage />
                        </RequirePermission>
                      }
                    />
                    <Route
                      path="/organizers"
                      element={
                        <RequirePermission anyOf={['platform.organizers.read']}>
                          <OrganizersPage />
                        </RequirePermission>
                      }
                    />
                    <Route
                      path="/chits"
                      element={
                        <RequirePermission anyOf={['platform.chits.read']}>
                          <ChitsPage />
                        </RequirePermission>
                      }
                    />
                    <Route
                      path="/communications"
                      element={
                        <RequirePermission
                          anyOf={[
                            'platform.comms.send_individual',
                            'platform.comms.call_log',
                            'platform.campaigns.manage',
                            'platform.campaigns.approve',
                            'platform.campaigns.reconcile',
                            'platform.workflows.manage',
                          ]}
                        >
                          <CommsPage />
                        </RequirePermission>
                      }
                    />
                    <Route
                      path="/support"
                      element={
                        <RequirePermission anyOf={['platform.support.read']}>
                          <SupportPage />
                        </RequirePermission>
                      }
                    />
                    <Route
                      path="/feedback"
                      element={
                        <RequirePermission anyOf={['platform.feedback.read']}>
                          <FeedbackPage />
                        </RequirePermission>
                      }
                    />
                    <Route
                      path="/departments"
                      element={
                        <RequirePermission anyOf={['platform.departments.read']}>
                          <DepartmentsPage />
                        </RequirePermission>
                      }
                    />
                    <Route
                      path="/department-tasks"
                      element={
                        <RequirePermission anyOf={['platform.departments.tasks.read']}>
                          <DepartmentTasksPage />
                        </RequirePermission>
                      }
                    />
                    <Route
                      path="/department-transfers"
                      element={
                        <RequirePermission anyOf={['platform.departments.transfers.read']}>
                          <DepartmentTransfersPage />
                        </RequirePermission>
                      }
                    />
                    <Route
                      path="/recruitment"
                      element={
                        <RequirePermission anyOf={['platform.recruitment.hiring.read']}>
                          <RecruitmentPage />
                        </RequirePermission>
                      }
                    />
                    <Route
                      path="/staff-lifecycle"
                      element={
                        <RequirePermission anyOf={['platform.staff.lifecycle.read']}>
                          <StaffLifecyclePage />
                        </RequirePermission>
                      }
                    />
                    <Route
                      path="/attendance"
                      element={
                        <RequirePermission anyOf={['platform.attendance.self', 'platform.attendance.read']}>
                          <AttendancePage />
                        </RequirePermission>
                      }
                    />
                    <Route
                      path="/leave"
                      element={
                        <RequirePermission anyOf={['platform.leave.self', 'platform.leave.review']}>
                          <LeavePage />
                        </RequirePermission>
                      }
                    />
                    <Route
                      path="/work-time"
                      element={
                        <RequirePermission anyOf={['platform.worktime.self', 'platform.worktime.read']}>
                          <WorkTimePage />
                        </RequirePermission>
                      }
                    />
                    <Route
                      path="/finance"
                      element={
                        <RequirePermission anyOf={['platform.finance.read', 'platform.finance.manage']}>
                          <FinanceOverviewPage />
                        </RequirePermission>
                      }
                    />
                    <Route
                      path="/finance/budgets"
                      element={
                        <RequirePermission anyOf={['platform.finance.read', 'platform.finance.budget.manage', 'platform.finance.manage']}>
                          <FinanceBudgetsPage />
                        </RequirePermission>
                      }
                    />
                    <Route
                      path="/finance/expenses"
                      element={
                        <RequirePermission anyOf={['platform.finance.read', 'platform.finance.expense.submit', 'platform.finance.manage']}>
                          <FinanceExpensesPage />
                        </RequirePermission>
                      }
                    />
                    <Route
                      path="/finance/income"
                      element={
                        <RequirePermission anyOf={['platform.finance.reconcile', 'platform.finance.manage']}>
                          <FinanceIncomePage />
                        </RequirePermission>
                      }
                    />
                    <Route
                      path="/finance/settings"
                      element={
                        <RequirePermission anyOf={['platform.finance.read', 'platform.finance.manage']}>
                          <FinanceSettingsPage />
                        </RequirePermission>
                      }
                    />
                    <Route
                      path="/staff"
                      element={
                        <RequirePermission anyOf={['platform.staff.read']}>
                          <StaffPage />
                        </RequirePermission>
                      }
                    />
                    <Route
                      path="/audit-logs"
                      element={
                        <RequirePermission anyOf={['platform.audit.read']}>
                          <AuditLogsPage />
                        </RequirePermission>
                      }
                    />
                    <Route path="/account/security" element={<SecurityAccountPage />} />
                    <Route path="*" element={<Navigate to="/" replace />} />
                  </Routes>
                </Layout>
              </RequireAuth>
            }
          />
        </Routes>
      </BrowserRouter>
    </AuthProvider>
  );
}
