// ============================================================
// SRE Gym Console — Shared Type Definitions
// ============================================================

// ---- Agent & LLM ----

export interface ModelConfig {
  id: string;
  name: string;
  provider: 'openai' | 'anthropic' | 'qwen' | 'custom';
  model_id: string;
  api_base: string;
  api_key_ref: string;          // secret reference, never raw key
  max_tokens: number;
  temperature: number;
  tier: 'advanced' | 'standard' | 'fast';
  enabled: boolean;
}

export interface AgentDefinition {
  id: string;
  name: string;
  description: string;
  system_prompt_ref: string;
  allowed_tools: string[];
  model_preference: { tier: string; fallback: string };
  max_iterations: number;
  output_schema_ref?: string;
  enabled: boolean;
}

export interface ChatMessage {
  id: string;
  role: 'user' | 'assistant' | 'system' | 'tool';
  content: string;
  tool_calls?: ToolCall[];
  timestamp: string;
  thinking?: string;            // chain-of-thought visible in debug
}

export interface ToolCall {
  id: string;
  name: string;
  arguments: string;
  result?: string;
  status: 'pending' | 'running' | 'success' | 'error';
}

export interface AgentSession {
  id: string;
  agent_id: string;
  drill_id?: string;
  status: 'active' | 'completed' | 'error';
  messages: ChatMessage[];
  created_at: string;
  updated_at: string;
}

// ---- Drill ----

export interface DrillPhase {
  name: string;
  status: 'pending' | 'running' | 'completed' | 'failed';
  started_at?: string;
  ended_at?: string;
}

export interface Drill {
  drill_id: string;
  name: string;
  status: 'pending' | 'running' | 'completed' | 'failed' | 'aborted';
  target_namespace: string;
  created_by: string;
  created_at: string;
  started_at?: string;
  ended_at?: string;
  current_phase: string;
  phases: DrillPhase[];
  agents_involved: string[];
  experiment_count: number;
  error_message?: string;
}

// ---- Chaos ----

export type FaultType =
  | 'NETWORK_DELAY' | 'NETWORK_LOSS' | 'NETWORK_PARTITION'
  | 'POD_FAILURE' | 'POD_KILL' | 'CONTAINER_KILL'
  | 'CPU_STRESS' | 'MEMORY_STRESS';

export interface GuardrailCheck {
  rule: string;
  passed: boolean;
  detail?: string;
}

export interface ChaosExperiment {
  experiment_id: string;
  drill_id: string;
  fault_type: FaultType;
  target_namespace: string;
  target_selector: Record<string, string>;
  phase: 'Waiting' | 'Running' | 'Finished' | 'Failed' | 'Paused';
  params: Record<string, unknown>;
  duration: string;
  started_at?: string;
  ended_at?: string;
  crd_name: string;
  crd_kind: string;
  error_message?: string;
  guardrail_checks?: GuardrailCheck[];
}

// ---- K8s Resources ----

export interface K8sNamespace {
  name: string;
  status: string;
  labels: Record<string, string>;
  created_at: string;
  pod_count: number;
}

export interface K8sPod {
  name: string;
  namespace: string;
  status: string;
  ready: string;            // e.g. "1/1"
  restarts: number;
  node: string;
  ip: string;
  age: string;
  labels: Record<string, string>;
  containers: K8sContainer[];
}

export interface K8sContainer {
  name: string;
  image: string;
  ready: boolean;
  restart_count: number;
  state: string;
}

export interface DeploymentCondition {
  type: string;
  status: string;
  reason: string;
  message: string;
}

export interface DeploymentContainer {
  name: string;
  image: string;
}

export interface K8sDeployment {
  name: string;
  namespace: string;
  replicas: number;
  ready_replicas: number;
  updated_replicas: number;
  available_replicas: number;
  strategy: string;
  age: string;
  labels: Record<string, string>;
  conditions: DeploymentCondition[];
  containers: DeploymentContainer[];
}

export interface ServicePort {
  name?: string;
  port: number;
  target_port: number;
  protocol: string;
  node_port?: number;
}

export interface K8sService {
  name: string;
  namespace: string;
  type: string;
  cluster_ip: string;
  ports: ServicePort[];
  age: string;
  selector: Record<string, string>;
}

export interface NodeCondition {
  type: string;
  status: string;
}

export interface K8sNode {
  name: string;
  status: string;
  roles: string[];
  version: string;
  os: string;
  kernel: string;
  container_runtime: string;
  cpu_capacity: string;
  memory_capacity: string;
  cpu_usage_pct: number;
  memory_usage_pct: number;
  pod_count: number;
  pod_capacity: number;
  conditions: NodeCondition[];
  age: string;
}

// ---- System ----

export interface SystemStatus {
  cluster_name: string;
  node_count: number;
  namespace_count: number;
  running_drills: number;
  active_experiments: number;
  chaos_mesh_ready: boolean;
  services: ServiceStatus[];
}

export interface ServiceStatus {
  name: string;
  namespace: string;
  ready: boolean;
  replicas: string;
  version: string;
}

// ---- Tool Registration ----

export interface RegisteredTool {
  tool_name: string;
  owner_service: string;
  endpoint: string;
  grpc_method: string;
  category: string;
  destructive: boolean;
  schema: Record<string, unknown>;
}
