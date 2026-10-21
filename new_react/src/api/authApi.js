import apiClient from "./client";
import { confirmSensitiveAction } from '../utils/actionConfirmation';

export const registerUser = (data) => {
  return apiClient.post("/auth/register", data);
};

export const loginUser = (data) => {
  let deviceId=localStorage.getItem('chit_device');
  if(!deviceId){deviceId=crypto.randomUUID();localStorage.setItem('chit_device',deviceId);}
  return apiClient.post("/auth/login", { ...data,deviceId });
};

export const submitKyc = async (data) => {
  const response = await apiClient.post("/auth/kyc", data);
  return response.data;
};

export const requestPasswordReset = async (identifier) => {
  const response = await apiClient.post("/auth/forgot-password", { identifier });
  return response.data;
};

export const verifyResetOtp = async (phone, otp) => {
  const response = await apiClient.post("/auth/verify-reset-otp", { phone, otp });
  return response.data;
};

export const resetPassword = async (payload) => {
  const response = await apiClient.post("/auth/reset-password", payload);
  return response.data;
};

export const adminResetMemberPassword = async (memberId) => {
  const response = await apiClient.post("/auth/admin/reset-member-password", { memberId },{headers:{'X-Action-Confirmation':await confirmSensitiveAction()}});
  return response.data;
};
