import axios from 'axios';
import api from './api';

export const getExpedientes = (params = {}) => api.get('/expedientes', { params });
export const getExpedientesByPadron = (padronId) => api.get(`/expedientes/padron/${padronId}`);
export const getExpediente = (id) => api.get(`/expedientes/${id}`);
export const createExpediente = (data) => api.post('/expedientes', data);
export const updateExpediente = (id, data) => api.put(`/expedientes/${id}`, data);
export const deleteExpediente = (id) => api.delete(`/expedientes/${id}`);

export const authorizeUser = (expedienteId, email) =>
  api.post(`/expedientes/${expedienteId}/authorize`, { email });

export const deauthorizeUser = (expedienteId, userId) =>
  api.delete(`/expedientes/${expedienteId}/authorize/${userId}`);

export const getExpedienteInfoRequest = (anno, descExpediente, numeroExp) => api.get(`/expedientes/expedientes_info/${anno}/${descExpediente}/${numeroExp}`)
