import { useState, useRef, useEffect } from 'react';
import {
  Card, Input, Button, Select, Space, Typography, Avatar, Tag, Collapse,
  Spin, Divider, List, theme, Empty,
} from 'antd';
import {
  SendOutlined, RobotOutlined, UserOutlined, ToolOutlined,
  CodeOutlined, ThunderboltOutlined, ReloadOutlined, PlusOutlined,
} from '@ant-design/icons';
import type { ChatMessage, ToolCall } from '@/types';

const { TextArea } = Input;
const { Text, Paragraph } = Typography;

// ---- Mock agent definitions ----
const agents = [
  { id: 'planning-agent', name: '演练规划 Agent', icon: <RobotOutlined /> },
  { id: 'fault-agent', name: '故障决策 Agent', icon: <ThunderboltOutlined /> },
  { id: 'diagnosis-agent', name: '诊断分析 Agent', icon: <CodeOutlined /> },
];

// ---- Mock conversation ----
const mockMessages: ChatMessage[] = [
  {
    id: '1', role: 'system', content: '你是 SRE 健身房的演练规划 Agent，帮助用户设计和执行 SRE 演练场景。',
    timestamp: '2026-06-07T09:00:00Z',
  },
  {
    id: '2', role: 'user', content: '我想对 order-service 进行一次网络延迟故障注入测试，目标命名空间是 drill-test-001。',
    timestamp: '2026-06-07T09:01:00Z',
  },
  {
    id: '3', role: 'assistant',
    content: '好的，我来帮你规划这次网络延迟故障注入。让我先检查一下目标命名空间的状态和当前运行的 Pod。',
    thinking: '用户想注入网络延迟故障。我需要先验证命名空间是否存在且有正确的标签，然后检查目标Pod，最后通过 chaos-runner 注入故障。',
    tool_calls: [
      {
        id: 'tc-1', name: 'query_namespace', arguments: '{"namespace": "drill-test-001"}',
        result: '{"exists": true, "labels": {"managed-by": "sre-gym", "sre-gym/drill-id": "drill-test-20260607-abc123"}, "pod_count": 2}',
        status: 'success',
      },
      {
        id: 'tc-2', name: 'inject_network_fault',
        arguments: '{"namespace": "drill-test-001", "fault_type": "NETWORK_DELAY", "latency": "200ms", "selector": {"app": "order-service"}, "duration": "60s"}',
        result: '{"experiment_id": "exp-net-delay-001", "status": "Injecting", "affected_pods": 2}',
        status: 'success',
      },
    ],
    timestamp: '2026-06-07T09:01:15Z',
  },
  {
    id: '4', role: 'assistant',
    content: '已成功注入网络延迟故障：\n\n- **故障类型**：NETWORK_DELAY（200ms 延迟）\n- **目标命名空间**：drill-test-001\n- **影响 Pod 数量**：2\n- **持续时间**：60 秒\n- **实验 ID**：exp-net-delay-001\n\n故障将在 60 秒后自动恢复。你可以在此期间观察 order-service 的响应时间变化。需要我同时启动压测来观察在故障下的性能表现吗？',
    timestamp: '2026-06-07T09:01:30Z',
  },
];

function ToolCallBlock({ tc }: { tc: ToolCall }) {
  const statusColors: Record<string, string> = {
    success: 'green', error: 'red', running: 'blue', pending: 'default',
  };
  return (
    <Collapse
      size="small"
      style={{ marginTop: 8 }}
      items={[{
        key: tc.id,
        label: (
          <Space>
            <ToolOutlined />
            <Text code>{tc.name}</Text>
            <Tag color={statusColors[tc.status]} style={{ fontSize: 11 }}>{tc.status}</Tag>
          </Space>
        ),
        children: (
          <Space direction="vertical" style={{ width: '100%' }} size={4}>
            <Text type="secondary" style={{ fontSize: 12 }}>Arguments:</Text>
            <pre style={{ margin: 0, fontSize: 12, whiteSpace: 'pre-wrap', background: 'rgba(0,0,0,0.2)', padding: 8, borderRadius: 4 }}>
              {JSON.stringify(JSON.parse(tc.arguments), null, 2)}
            </pre>
            {tc.result && (
              <>
                <Text type="secondary" style={{ fontSize: 12 }}>Result:</Text>
                <pre style={{ margin: 0, fontSize: 12, whiteSpace: 'pre-wrap', background: 'rgba(0,0,0,0.2)', padding: 8, borderRadius: 4 }}>
                  {JSON.stringify(JSON.parse(tc.result), null, 2)}
                </pre>
              </>
            )}
          </Space>
        ),
      }]}
    />
  );
}

function MessageBubble({ msg }: { msg: ChatMessage }) {
  const { token } = theme.useToken();
  if (msg.role === 'system') return null;

  const isUser = msg.role === 'user';
  return (
    <div style={{
      display: 'flex',
      flexDirection: isUser ? 'row-reverse' : 'row',
      gap: 12,
      marginBottom: 16,
      alignItems: 'flex-start',
    }}>
      <Avatar
        icon={isUser ? <UserOutlined /> : <RobotOutlined />}
        style={{ backgroundColor: isUser ? token.colorPrimary : '#52c41a', flexShrink: 0 }}
      />
      <div style={{
        maxWidth: '75%',
        background: isUser ? token.colorPrimary : token.colorBgElevated,
        padding: '12px 16px',
        borderRadius: 12,
        borderTopRightRadius: isUser ? 2 : 12,
        borderTopLeftRadius: isUser ? 12 : 2,
      }}>
        {msg.thinking && (
          <Collapse
            ghost
            size="small"
            style={{ marginBottom: 8 }}
            items={[{
              key: 'think',
              label: <Text type="secondary" style={{ fontSize: 12 }}>Chain of Thought</Text>,
              children: <Text type="secondary" italic style={{ fontSize: 12 }}>{msg.thinking}</Text>,
            }]}
          />
        )}
        <Paragraph style={{ margin: 0, whiteSpace: 'pre-wrap', color: isUser ? '#fff' : undefined }}>
          {msg.content}
        </Paragraph>
        {msg.tool_calls?.map((tc) => <ToolCallBlock key={tc.id} tc={tc} />)}
        <Text type="secondary" style={{ fontSize: 11, display: 'block', marginTop: 6, textAlign: 'right' }}>
          {new Date(msg.timestamp).toLocaleTimeString('zh-CN')}
        </Text>
      </div>
    </div>
  );
}

export default function AgentChat() {
  const [selectedAgent, setSelectedAgent] = useState(agents[0].id);
  const [messages, setMessages] = useState<ChatMessage[]>(mockMessages);
  const [input, setInput] = useState('');
  const [loading, setLoading] = useState(false);
  const chatEndRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    chatEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages]);

  const handleSend = () => {
    if (!input.trim()) return;
    const userMsg: ChatMessage = {
      id: `u-${Date.now()}`,
      role: 'user',
      content: input.trim(),
      timestamp: new Date().toISOString(),
    };
    setMessages((prev) => [...prev, userMsg]);
    setInput('');
    setLoading(true);

    // Simulated response — in production, call sendMessage API or WebSocket
    setTimeout(() => {
      const assistantMsg: ChatMessage = {
        id: `a-${Date.now()}`,
        role: 'assistant',
        content: '收到你的请求，我正在分析并准备执行。这是一个模拟响应 — 实际部署后将由 agent-gateway 驱动 LLM 生成真实回复。',
        timestamp: new Date().toISOString(),
      };
      setMessages((prev) => [...prev, assistantMsg]);
      setLoading(false);
    }, 1500);
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: 'calc(100vh - 120px)' }}>
      {/* Header */}
      <Card size="small" style={{ marginBottom: 12 }}>
        <Space wrap>
          <Text strong>Agent:</Text>
          <Select
            value={selectedAgent}
            onChange={setSelectedAgent}
            style={{ width: 200 }}
            options={agents.map(a => ({ value: a.id, label: a.name }))}
          />
          <Button icon={<PlusOutlined />} onClick={() => setMessages([mockMessages[0]])}>
            新会话
          </Button>
          <Button icon={<ReloadOutlined />} type="text" />
        </Space>
      </Card>

      {/* Chat Area */}
      <Card
        style={{ flex: 1, overflow: 'hidden', display: 'flex', flexDirection: 'column' }}
        styles={{ body: { flex: 1, overflow: 'auto', padding: '16px 16px 0' } }}
      >
        {messages.length <= 1 ? (
          <Empty description="选择 Agent 并开始对话" />
        ) : (
          messages.map((msg) => <MessageBubble key={msg.id} msg={msg} />)
        )}
        {loading && (
          <div style={{ display: 'flex', gap: 12, marginBottom: 16 }}>
            <Avatar icon={<RobotOutlined />} style={{ backgroundColor: '#52c41a' }} />
            <Spin size="small" />
          </div>
        )}
        <div ref={chatEndRef} />
      </Card>

      {/* Input */}
      <div style={{ marginTop: 12, display: 'flex', gap: 8 }}>
        <TextArea
          value={input}
          onChange={(e) => setInput(e.target.value)}
          placeholder="输入消息，描述你想执行的演练操作..."
          autoSize={{ minRows: 1, maxRows: 4 }}
          onPressEnter={(e) => {
            if (!e.shiftKey) { e.preventDefault(); handleSend(); }
          }}
          style={{ flex: 1 }}
        />
        <Button
          type="primary"
          icon={<SendOutlined />}
          onClick={handleSend}
          loading={loading}
          style={{ height: 'auto' }}
        >
          发送
        </Button>
      </div>
    </div>
  );
}
