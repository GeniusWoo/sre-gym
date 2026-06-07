// ============================================================
// API Client — all backend communication goes through here
// ============================================================

const BASE = '/api/v1';

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${BASE}${path}`, {
    headers: { 'Content-Type': 'application/json', ...init?.headers },
    ...init,
  });
  if (!res.ok) {
    const body = await res.text();
    throw new Error(`API ${res.status}: ${body}`);
  }
  return res.json();
}

// ---- Dashboard ----
export const getDashboard = () => request<import('@/types').SystemStatus>('/system/status');

// ---- Drills ----
export const listDrills = () => request<import('@/types').Drill[]>('/drills');
export const getDrill   = (id: string) => request<import('@/types').Drill>(`/drills/${id}`);

// ---- Chaos Experiments ----
export const listExperiments = (drillId?: string) => {
  const q = drillId ? `?drill_id=${drillId}` : '';
  return request<import('@/types').ChaosExperiment[]>(`/chaos/experiments${q}`);
};

// ---- K8s Resources ----
export const listNamespaces  = () => request<import('@/types').K8sNamespace[]>('/k8s/namespaces');
export const listPods        = (ns?: string) => request<import('@/types').K8sPod[]>(`/k8s/pods${ns ? `?namespace=${ns}` : ''}`);
export const listDeployments = (ns?: string) => request<import('@/types').K8sDeployment[]>(`/k8s/deployments${ns ? `?namespace=${ns}` : ''}`);
export const listServices    = (ns?: string) => request<import('@/types').K8sService[]>(`/k8s/services${ns ? `?namespace=${ns}` : ''}`);
export const listNodes       = () => request<import('@/types').K8sNode[]>('/k8s/nodes');

// ---- Agent ----
export const listAgents  = () => request<import('@/types').AgentDefinition[]>('/agents');
export const getAgent    = (id: string) => request<import('@/types').AgentDefinition>(`/agents/${id}`);
export const updateAgent = (id: string, patch: Partial<import('@/types').AgentDefinition>) =>
  request<import('@/types').AgentDefinition>(`/agents/${id}`, { method: 'PATCH', body: JSON.stringify(patch) });

export const listSessions   = () => request<import('@/types').AgentSession[]>('/agent/sessions');
export const getSession     = (id: string) => request<import('@/types').AgentSession>(`/agent/sessions/${id}`);
export const createSession  = (agentId: string, drillId?: string) =>
  request<import('@/types').AgentSession>('/agent/sessions', {
    method: 'POST',
    body: JSON.stringify({ agent_id: agentId, drill_id: drillId }),
  });
export const sendMessage = (sessionId: string, content: string) =>
  request<import('@/types').ChatMessage>(`/agent/sessions/${sessionId}/messages`, {
    method: 'POST',
    body: JSON.stringify({ content }),
  });

// ---- Models ----
export const listModels  = () => request<import('@/types').ModelConfig[]>('/models');
export const updateModel = (id: string, patch: Partial<import('@/types').ModelConfig>) =>
  request<import('@/types').ModelConfig>(`/models/${id}`, { method: 'PATCH', body: JSON.stringify(patch) });
export const createModel = (cfg: Omit<import('@/types').ModelConfig, 'id'>) =>
  request<import('@/types').ModelConfig>('/models', { method: 'POST', body: JSON.stringify(cfg) });

// ---- Tools ----
export const listTools = () => request<import('@/types').RegisteredTool[]>('/tools');
