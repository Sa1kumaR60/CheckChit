import api from "./client";

const headers = (confirmation) =>
  confirmation ? { headers: { "X-Action-Confirmation": confirmation } } : {};

export const getEligibleInterchangeMembers = async (chitId) => {
  const { data } = await api.get(`/chits/${chitId}/position-interchange/eligible`);
  return data;
};

export const listInterchangeRequests = async (chitId) => {
  const { data } = await api.get(`/chits/${chitId}/position-interchange`);
  return data.requests || [];
};

export const initiateInterchangeRequest = async (chitId, payload, confirmation) => {
  const { data } = await api.post(
    `/chits/${chitId}/position-interchange`,
    payload,
    headers(confirmation)
  );
  return data;
};

export const respondInterchangeRequest = async (chitId, requestId, payload, confirmation = null) => {
  const { data } = await api.post(
    `/chits/${chitId}/position-interchange/${requestId}/respond`,
    payload,
    headers(confirmation)
  );
  return data;
};

export const withdrawInterchangeRequest = async (chitId, requestId, payload = {}) => {
  const { data } = await api.post(
    `/chits/${chitId}/position-interchange/${requestId}/withdraw`,
    payload
  );
  return data;
};

export const reviewInterchangeRequest = async (chitId, requestId, payload, confirmation = null) => {
  const { data } = await api.post(
    `/chits/${chitId}/position-interchange/${requestId}/review`,
    payload,
    headers(confirmation)
  );
  return data;
};
