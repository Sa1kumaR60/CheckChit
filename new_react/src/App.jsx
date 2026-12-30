import { useState } from "react";
import { BrowserRouter, Routes, Route } from "react-router-dom";

import ProtectedRoute from "./components/ProtectedRoute";
import ConnectionGate from "./components/ConnectionGate";
import AdminDashboard from "./pages/AdminDashboard";
import AuctionPage from "./pages/AuctionPage";
import ChitDetailsPage from "./pages/ChitDetailsPage";
import CreateChit from "./pages/CreateChit";
import Login from "./pages/Login";
import ForgotPassword from "./pages/ForgotPassword";
import ResetPasswordLink from "./pages/ResetPasswordLink";
import MemberDashboard from "./pages/MemberDashboard";
import PaymentPage from "./pages/PaymentPage";
import Register from "./pages/Register";
import MonthlyReport from "./pages/MonthlyReport";
import ProfilePage from "./pages/ProfilePage";
import KycCallbackPage from "./pages/KycCallbackPage";
import KycSimulatorPage from "./pages/KycSimulatorPage";
import { LanguageProvider } from './i18n';
import CommunicationBar from './components/CommunicationBar';
import ActionConfirmation from './components/ActionConfirmation';
import NotificationsPage from './pages/NotificationsPage';
import ChatsPage from './pages/ChatsPage';
import SupportPage from './pages/SupportPage';
import SecurityPage from './pages/SecurityPage';
import PlatformSupportPage from './pages/PlatformSupportPage';
import AiAssistantWidget from './components/AiAssistantWidget';
import './components/Communications.css';

function App() {
  const [aiOpen, setAiOpen] = useState(false);
  return (
    <ConnectionGate>
    <BrowserRouter>
      <LanguageProvider>
      <CommunicationBar aiOpen={aiOpen} onToggleAi={() => setAiOpen((prev) => !prev)} />
      <ActionConfirmation />
      <Routes>
        <Route path="/support" element={<SupportPage />} />
        <Route path="/notifications" element={<ProtectedRoute><NotificationsPage /></ProtectedRoute>} />
        <Route path="/chats" element={<ProtectedRoute allowedRoles={["MEMBER", "ADMIN"]}><ChatsPage /></ProtectedRoute>} />
        <Route path="/security" element={<ProtectedRoute><SecurityPage /></ProtectedRoute>} />
        <Route path="/" element={<Login />} />
        <Route path="/register" element={<Register />} />
        <Route path="/forgot-password" element={<ForgotPassword />} />
        <Route path="/reset-password" element={<ResetPasswordLink />} />
        <Route path="/kyc/simulator" element={<ProtectedRoute><KycSimulatorPage /></ProtectedRoute>} />
        <Route
          path="/kyc/callback"
          element={
            <ProtectedRoute>
              <KycCallbackPage />
            </ProtectedRoute>
          }
        />
        <Route
          path="/profile"
          element={
            <ProtectedRoute>
              <ProfilePage />
            </ProtectedRoute>
          }
        />
        <Route
          path="/create-chit"
          element={
            <ProtectedRoute allowedRole="ADMIN">
              <CreateChit />
            </ProtectedRoute>
          }
        />
        <Route
          path="/admin"
          element={
            <ProtectedRoute allowedRole="ADMIN">
              <AdminDashboard />
            </ProtectedRoute>
          }
        />
        <Route
          path="/member"
          element={
            <ProtectedRoute allowedRole="MEMBER">
              <MemberDashboard />
            </ProtectedRoute>
          }
        />
        <Route
          path="/platform-support"
          element={
            <ProtectedRoute allowedRole="SUPPORT_ADMIN">
              <PlatformSupportPage />
            </ProtectedRoute>
          }
        />
        <Route
          path="/payments"
          element={
            <ProtectedRoute allowedRoles={["MEMBER", "ADMIN"]}>
              <PaymentPage />
            </ProtectedRoute>
          }
        />
        <Route
          path="/auctions"
          element={
            <ProtectedRoute allowedRoles={["MEMBER", "ADMIN"]}>
              <AuctionPage />
            </ProtectedRoute>
          }
        />
        <Route
          path="/monthly-reports"
          element={
            <ProtectedRoute allowedRole="ADMIN">
              <MonthlyReport />
            </ProtectedRoute>
          }
        />
        <Route
          path="/chits/:chitId"
          element={
            <ProtectedRoute allowedRoles={["MEMBER", "ADMIN"]}>
              <ChitDetailsPage />
            </ProtectedRoute>
          }
        />
      </Routes>
      <AiAssistantWidget open={aiOpen} onClose={() => setAiOpen(false)} />
      </LanguageProvider>
    </BrowserRouter>
    </ConnectionGate>
  );
}

export default App;
