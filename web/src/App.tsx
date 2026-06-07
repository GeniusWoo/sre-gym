import { Routes, Route, Navigate } from 'react-router-dom';
import MainLayout from './layouts/MainLayout';
import Dashboard from './pages/Dashboard';
import AgentChat from './pages/Agent/Chat';
import AgentConfig from './pages/Agent/Config';
import ModelConfig from './pages/Agent/Models';
import ToolRegistry from './pages/Agent/Tools';
import DrillList from './pages/Drills/List';
import Namespaces from './pages/Resources/Namespaces';
import Pods from './pages/Resources/Pods';
import Deployments from './pages/Resources/Deployments';
import Services from './pages/Resources/Services';
import Nodes from './pages/Resources/Nodes';
import Experiments from './pages/Chaos/Experiments';

export default function App() {
  return (
    <Routes>
      <Route path="/" element={<MainLayout />}>
        <Route index element={<Navigate to="/dashboard" replace />} />
        <Route path="dashboard" element={<Dashboard />} />

        {/* Agent */}
        <Route path="agent/chat" element={<AgentChat />} />
        <Route path="agent/config" element={<AgentConfig />} />
        <Route path="agent/models" element={<ModelConfig />} />
        <Route path="agent/tools" element={<ToolRegistry />} />

        {/* Drills */}
        <Route path="drills" element={<DrillList />} />

        {/* K8s Resources */}
        <Route path="resources/namespaces" element={<Namespaces />} />
        <Route path="resources/pods" element={<Pods />} />
        <Route path="resources/deployments" element={<Deployments />} />
        <Route path="resources/services" element={<Services />} />
        <Route path="resources/nodes" element={<Nodes />} />

        {/* Chaos */}
        <Route path="chaos/experiments" element={<Experiments />} />
      </Route>
    </Routes>
  );
}
