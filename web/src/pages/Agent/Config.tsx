import { useState, useEffect, useCallback } from 'react';
import {
  Card, Table, Tag, Switch, Button, Drawer, Form, Input, Select,
  InputNumber, Space, Typography, Descriptions, Badge, Tooltip, List,
  Spin, message,
} from 'antd';
import {
  RobotOutlined, EditOutlined, PlusOutlined, ToolOutlined,
  LockOutlined, UnlockOutlined,
} from '@ant-design/icons';
import type { AgentDefinition } from '@/types';
import { listAgents, updateAgent } from '@/services/api';

const { Title, Text, Paragraph } = Typography;

const tierColors: Record<string, string> = {
  advanced: 'gold', standard: 'blue', fast: 'green',
};

export default function AgentConfig() {
  const [agents, setAgents] = useState<AgentDefinition[]>([]);
  const [loading, setLoading] = useState(true);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [editing, setEditing] = useState<AgentDefinition | null>(null);
  const [form] = Form.useForm();

  const loadData = useCallback(async () => {
    setLoading(true);
    try {
      setAgents(await listAgents());
    } catch (e: any) {
      message.error('加载 Agent 配置失败: ' + e.message);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { loadData(); }, [loadData]);

  const openEdit = (agent: AgentDefinition) => {
    setEditing(agent);
    form.setFieldsValue(agent);
    setDrawerOpen(true);
  };

  const handleSave = async () => {
    if (!editing) return;
    try {
      const values = form.getFieldsValue();
      await updateAgent(editing.id, values);
      message.success('保存成功');
      setDrawerOpen(false);
      loadData();
    } catch (e: any) {
      message.error('保存失败: ' + e.message);
    }
  };

  const columns = [
    {
      title: 'Agent', dataIndex: 'name', key: 'name',
      render: (name: string, r: AgentDefinition) => (
        <Space>
          <RobotOutlined style={{ color: r.enabled ? '#52c41a' : '#999' }} />
          <Text strong>{name}</Text>
        </Space>
      ),
    },
    { title: '描述', dataIndex: 'description', key: 'desc', ellipsis: true },
    {
      title: '模型偏好', dataIndex: 'model_preference', key: 'model',
      render: (p: { tier: string; fallback: string }) => (
        <Space size={4}>
          <Tag color={tierColors[p.tier]}>{p.tier}</Tag>
          <Text type="secondary" style={{ fontSize: 11 }}> fallback: {p.fallback}</Text>
        </Space>
      ),
    },
    {
      title: '工具数', dataIndex: 'allowed_tools', key: 'tools',
      align: 'center' as const,
      render: (tools: string[]) => (
        <Tooltip title={tools.join(', ')}>
          <Tag icon={<ToolOutlined />}>{tools.length}</Tag>
        </Tooltip>
      ),
    },
    {
      title: '最大轮次', dataIndex: 'max_iterations', key: 'iter', align: 'center' as const,
    },
    {
      title: '状态', dataIndex: 'enabled', key: 'enabled',
      render: (v: boolean) => <Switch checked={v} size="small" />,
    },
    {
      title: '操作', key: 'action',
      render: (_: unknown, r: AgentDefinition) => (
        <Button type="link" icon={<EditOutlined />} onClick={() => openEdit(r)}>
          编辑
        </Button>
      ),
    },
  ];

  return (
    <Space direction="vertical" size="large" style={{ width: '100%' }}>
      <Card
        title={<><RobotOutlined /> Agent 角色配置</>}
        extra={<Button type="primary" icon={<PlusOutlined />}>添加 Agent</Button>}
      >
        <Spin spinning={loading}>
          <Table dataSource={agents} columns={columns} rowKey="id" pagination={false} size="middle" />
        </Spin>
      </Card>

      {/* Security note */}
      <Card size="small" title={<><LockOutlined /> 工具权限隔离原则</>}>
        <List
          size="small"
          dataSource={[
            { agent: '规划 Agent', access: '只读拓扑、知识库检索', denied: '所有破坏性工具', icon: <UnlockOutlined style={{ color: '#52c41a' }} /> },
            { agent: '压测 Agent', access: 'JMX 构造、压测控制', denied: '故障注入工具', icon: <UnlockOutlined style={{ color: '#1677ff' }} /> },
            { agent: '故障决策 Agent', access: '故障原子注入/回收/查询', denied: '压测脚本构造', icon: <UnlockOutlined style={{ color: '#faad14' }} /> },
            { agent: '诊断 Agent', access: '只读分析数据、知识库', denied: '所有执行类工具', icon: <UnlockOutlined style={{ color: '#52c41a' }} /> },
          ]}
          renderItem={(item) => (
            <List.Item>
              <List.Item.Meta
                avatar={item.icon}
                title={item.agent}
                description={<><Tag color="green">可用: {item.access}</Tag> <Tag color="red">禁用: {item.denied}</Tag></>}
              />
            </List.Item>
          )}
        />
      </Card>

      {/* Edit Drawer */}
      <Drawer
        title={`编辑 Agent: ${editing?.name}`}
        open={drawerOpen}
        onClose={() => setDrawerOpen(false)}
        width={520}
        extra={<Button type="primary" onClick={handleSave}>保存</Button>}
      >
        <Form form={form} layout="vertical">
          <Form.Item label="名称" name="name" rules={[{ required: true }]}>
            <Input />
          </Form.Item>
          <Form.Item label="描述" name="description">
            <Input.TextArea rows={2} />
          </Form.Item>
          <Form.Item label="System Prompt 引用" name="system_prompt_ref">
            <Input placeholder="prompts/planning/v3" />
          </Form.Item>
          <Form.Item label="模型层级" name={['model_preference', 'tier']}>
            <Select options={[
              { value: 'advanced', label: 'Advanced (高质量)' },
              { value: 'standard', label: 'Standard (平衡)' },
              { value: 'fast', label: 'Fast (低延迟)' },
            ]} />
          </Form.Item>
          <Form.Item label="最大 FC 轮次" name="max_iterations">
            <InputNumber min={1} max={30} />
          </Form.Item>
          <Form.Item label="授权工具" name="allowed_tools">
            <Select mode="tags" placeholder="输入工具名称" />
          </Form.Item>
        </Form>
      </Drawer>
    </Space>
  );
}
