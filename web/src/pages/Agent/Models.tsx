import { useState, useEffect, useCallback } from 'react';
import {
  Card, Table, Tag, Switch, Button, Modal, Form, Input, Select,
  InputNumber, Space, Typography, Descriptions, Slider, Row, Col, Alert,
  Spin, message,
} from 'antd';
import {
  ApiOutlined, PlusOutlined, EditOutlined,
  CheckCircleOutlined, ExclamationCircleOutlined,
} from '@ant-design/icons';
import type { ModelConfig } from '@/types';
import { listModels, updateModel, createModel } from '@/services/api';

const { Text } = Typography;

const providerColors: Record<string, string> = {
  openai: 'green', anthropic: 'orange', qwen: 'blue', custom: 'purple',
};
const tierColors: Record<string, string> = {
  advanced: 'gold', standard: 'blue', fast: 'cyan',
};
const tierLabels: Record<string, string> = {
  advanced: '高质量', standard: '平衡', fast: '低延迟',
};

export default function ModelConfigPage() {
  const [models, setModels] = useState<ModelConfig[]>([]);
  const [loading, setLoading] = useState(true);
  const [modalOpen, setModalOpen] = useState(false);
  const [editing, setEditing] = useState<ModelConfig | null>(null);
  const [form] = Form.useForm();

  const loadData = useCallback(async () => {
    setLoading(true);
    try {
      setModels(await listModels());
    } catch (e: any) {
      message.error('加载模型配置失败: ' + e.message);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { loadData(); }, [loadData]);

  const openEdit = (model?: ModelConfig) => {
    setEditing(model || null);
    form.resetFields();
    if (model) form.setFieldsValue(model);
    setModalOpen(true);
  };

  const handleSave = async () => {
    try {
      const values = form.getFieldsValue();
      if (editing) {
        await updateModel(editing.id, values);
      } else {
        await createModel(values);
      }
      message.success('保存成功');
      setModalOpen(false);
      loadData();
    } catch (e: any) {
      message.error('保存失败: ' + e.message);
    }
  };

  const columns = [
    {
      title: '模型名称', dataIndex: 'name', key: 'name',
      render: (name: string, r: ModelConfig) => (
        <Space>
          <ApiOutlined style={{ color: r.enabled ? '#52c41a' : '#999' }} />
          <Text strong>{name}</Text>
        </Space>
      ),
    },
    {
      title: '供应商', dataIndex: 'provider', key: 'provider',
      render: (p: string) => <Tag color={providerColors[p]}>{p.toUpperCase()}</Tag>,
    },
    { title: 'Model ID', dataIndex: 'model_id', key: 'model_id',
      render: (v: string) => <Text code style={{ fontSize: 12 }}>{v}</Text>,
    },
    {
      title: '层级', dataIndex: 'tier', key: 'tier',
      render: (t: string) => <Tag color={tierColors[t]}>{tierLabels[t]}</Tag>,
    },
    {
      title: 'Temperature', dataIndex: 'temperature', key: 'temp', align: 'center' as const,
    },
    {
      title: 'Max Tokens', dataIndex: 'max_tokens', key: 'tokens', align: 'center' as const,
      render: (v: number) => v.toLocaleString(),
    },
    {
      title: '状态', dataIndex: 'enabled', key: 'enabled',
      render: (v: boolean) => <Switch checked={v} size="small" />,
    },
    {
      title: '操作', key: 'action',
      render: (_: unknown, r: ModelConfig) => (
        <Space>
          <Button type="link" size="small" icon={<EditOutlined />} onClick={() => openEdit(r)}>编辑</Button>
        </Space>
      ),
    },
  ];

  return (
    <Space direction="vertical" size="large" style={{ width: '100%' }}>
      <Alert
        message="模型路由策略"
        description="Agent 请求按 tier 匹配模型：优先选择同 tier 且 enabled 的模型，若不可用则降级到 fallback tier。模型可插拔，支持私有化部署（vLLM/TGI）和外部 API。"
        type="info"
        showIcon
      />

      <Card
        title={<><ApiOutlined /> 大模型配置</>}
        extra={<Button type="primary" icon={<PlusOutlined />} onClick={() => openEdit()}>添加模型</Button>}
      >
        <Spin spinning={loading}>
          <Table dataSource={models} columns={columns} rowKey="id" pagination={false} size="middle" />
        </Spin>
      </Card>

      {/* Tier summary */}
      <Row gutter={16}>
        {['advanced', 'standard', 'fast'].map(tier => {
          const tierModels = models.filter(m => m.tier === tier);
          const active = tierModels.filter(m => m.enabled);
          return (
            <Col span={8} key={tier}>
              <Card size="small" title={<Tag color={tierColors[tier]}>{tierLabels[tier]} ({tier})</Tag>}>
                <Descriptions column={1} size="small">
                  <Descriptions.Item label="已配置模型">{tierModels.length}</Descriptions.Item>
                  <Descriptions.Item label="已启用">
                    {active.length > 0
                      ? <Text type="success"><CheckCircleOutlined /> {active.length} 个</Text>
                      : <Text type="warning"><ExclamationCircleOutlined /> 无可用模型</Text>
                    }
                  </Descriptions.Item>
                  <Descriptions.Item label="模型列表">
                    {tierModels.map(m => (
                      <Tag key={m.id} color={m.enabled ? undefined : 'default'} style={{ fontSize: 11 }}>{m.name}</Tag>
                    ))}
                  </Descriptions.Item>
                </Descriptions>
              </Card>
            </Col>
          );
        })}
      </Row>

      {/* Edit Modal */}
      <Modal
        title={editing ? `编辑模型: ${editing.name}` : '添加模型'}
        open={modalOpen}
        onCancel={() => setModalOpen(false)}
        onOk={handleSave}
        width={600}
      >
        <Form form={form} layout="vertical" style={{ marginTop: 16 }}>
          <Row gutter={16}>
            <Col span={12}>
              <Form.Item label="模型名称" name="name" rules={[{ required: true }]}>
                <Input placeholder="GPT-4o" />
              </Form.Item>
            </Col>
            <Col span={12}>
              <Form.Item label="供应商" name="provider" rules={[{ required: true }]}>
                <Select options={[
                  { value: 'openai', label: 'OpenAI' },
                  { value: 'anthropic', label: 'Anthropic' },
                  { value: 'qwen', label: 'Qwen (通义千问)' },
                  { value: 'custom', label: '自定义 (OpenAI 兼容)' },
                ]} />
              </Form.Item>
            </Col>
          </Row>
          <Form.Item label="Model ID" name="model_id" rules={[{ required: true }]}>
            <Input placeholder="gpt-4o-2024-08-06" />
          </Form.Item>
          <Form.Item label="API Base URL" name="api_base" rules={[{ required: true }]}>
            <Input placeholder="https://api.openai.com/v1" />
          </Form.Item>
          <Form.Item label="API Key 引用 (Secret Ref)" name="api_key_ref">
            <Input placeholder="secret/openai-key" />
          </Form.Item>
          <Row gutter={16}>
            <Col span={8}>
              <Form.Item label="层级" name="tier">
                <Select options={[
                  { value: 'advanced', label: 'Advanced' },
                  { value: 'standard', label: 'Standard' },
                  { value: 'fast', label: 'Fast' },
                ]} />
              </Form.Item>
            </Col>
            <Col span={8}>
              <Form.Item label="Max Tokens" name="max_tokens">
                <InputNumber min={256} max={128000} style={{ width: '100%' }} />
              </Form.Item>
            </Col>
            <Col span={8}>
              <Form.Item label="Temperature" name="temperature">
                <Slider min={0} max={2} step={0.1} />
              </Form.Item>
            </Col>
          </Row>
        </Form>
      </Modal>
    </Space>
  );
}
