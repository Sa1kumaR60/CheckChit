import api from './client';

export const createSupportTicket = (payload) =>
  api.post('/support/tickets', payload);

export const listSupportTickets = (params = {}) =>
  api.get('/support/tickets', { params });

export const getSupportTicket = (ticketId) =>
  api.get(`/support/tickets/${ticketId}`);

export const replySupportTicket = (ticketId, message) =>
  api.post(`/support/tickets/${ticketId}/replies`, { message });

export const assignSupportTicket = (ticketId, payload) =>
  api.patch(`/support/tickets/${ticketId}/assign`, payload);

export const updateSupportTicketStatus = (ticketId, payload) =>
  api.patch(`/support/tickets/${ticketId}/status`, payload);

export const listSupportAgents = () =>
  api.get('/support/agents');
