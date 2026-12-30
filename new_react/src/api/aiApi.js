import api from './client';

export const getAiSuggestions = (path) =>
  api.get('/ai/suggestions', { params: { path } });

export const sendAiMessage = ({ message, history, conversationId, currentPath, locale }) =>
  api.post('/ai/chat', { message, history, conversationId, currentPath, locale });

export const listAiConversations = ({ limit = 20, cursor = null } = {}) =>
  api.get('/ai/conversations', { params: { limit, ...(cursor ? { cursor } : {}) } });

export const getAiConversation = (conversationId, { limit = 50 } = {}) =>
  api.get(`/ai/conversations/${conversationId}`, { params: { limit } });

export const renameAiConversation = (conversationId, title) =>
  api.patch(`/ai/conversations/${conversationId}`, { title });

export const deleteAiConversation = (conversationId) =>
  api.delete(`/ai/conversations/${conversationId}`);

export const clearAiConversations = () =>
  api.delete('/ai/conversations');
