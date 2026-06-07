import { useState, useEffect, useCallback } from 'react';
import {
  Card, Table, Tag, Space, Typography, Badge, Button, Input, Select,
  Drawer, Descriptions, Steps, Spin, message,
} from 'antd';
import {
  ExperimentOutlined, SearchOutlined, ReloadOutlined, PlusOutlined,
  EyeOutlined, PlayCircleOutlined, PauseCircleOutlined, StopOutlined,
} from '@ant-design/icons';
import type { Drill } from '@/types';
import { listDrills } from '@/services/api';

const { Text } = Typography;

const statusColors: Record<string, string> = {
  pending: 'default', running: 'processing', completed: 'success', failed: 'error', aborted: 'warning',
};
const statusLabels: Record<string, string> = {
  pending: '待执行', running: '运行中', completed: '已完成', failed: '失败', aborted: '已中止',
};
const phaseLabels: Record<string, string> = {
  environment_setup: '环境准备', baseline_load: '基线压测', fault_injection: '故障注入',
  observation: '观察', recovery: '恢复', analysis: '分析', pending: '待启动',
};

export default function DrillList() {
  const [drills, setDrills] = useState<Drill[]>([]);
  const [loading, setLoading] = useState(true);
  const [detail, setDetail] = useState<Drill | null>(null);
  const [statusFilter, setStatusFilter] = useState<string>('');

  const loadData = useCallback(async () => {
    setLoading(true);
    try {
      setDrills(await listDrills());
    } catch (e: any) {
      message.error('加载演练列表失败: ' + e.message);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { loadData(); }, [loadData]);

  const filtered = statusFilter ? drills.filter(d => d.status === statusFilter) : drills;

  const columns = [
    {
      title: '演练 ID', dataIndex: 'drill_id', key: 'id',
      render: (v: string, r: Drill) => (
        <Button type="link" size="small" onClick={() => setDetail(r)}>
          <Text code style={{ fontSize: 11 }}>{v}</Text>
        </Button>
      ),
    },
    { title: '名称', dataIndex: 'name', key: 'name', render: (v: string) => <Text strong>{v}</Text> },
    {
      title: '状态', dataIndex: 'status', key: 'status',
      render: (v: string) => <Badge status={statusColors[v] as any} text={statusLabels[v]} />,
    },
    {
      title: '当前阶段', dataIndex: 'current_phase', key: 'phase',
      render: (v: string) => <Tag>{phaseLabels[v] || v}</Tag>,
    },
    {
      title: '目标命名空间', dataIndex: 'target_namespace', key: 'ns',
      render: (v: string) => <Tag color="blue">{v}</Tag>,
    },
    {
      title: 'Agent', dataIndex: 'agents_involved', key: 'agents',
      render: (agents: string[]) => (
        <Space wrap size={2}>
          {agents.map(a => <Tag key={a} style={{ fontSize: 10 }}>{a.replace('-agent', '')}</Tag>)}
        </Space>
      ),
    },
    {
      title: '实验数', dataIndex: 'experiment_count', key: 'exp', align: 'center' as const,
    },
    {
      title: '操作', key: 'action',
      render: (_: unknown, r: Drill) => (
        <Space>
          <Button type="text" size="small" icon={<EyeOutlined />} onClick={() => setDetail(r)} />
          {r.status === 'running' && (
            <>
              <Button type="text" size="small" icon={<PauseCircleOutlined />} />
              <Button type="text" size="small" danger icon={<StopOutlined />} />
            </>
          )}
          {r.status === 'pending' && (
            <Button type="text" size="small" icon={<PlayCircleOutlined />} style={{ color: '#52c41a' }} />
          )}
        </Space>
      ),
    },
  ];

  return (
    <>
      <Card
        title={<><ExperimentOutlined /> 演练管理</>}
        extra={
          <Space>
            <Select
              allowClear placeholder="状态"
              style={{ width: 120 }}
              value={statusFilter || undefined}
              onChange={(v) => setStatusFilter(v || '')}
              options={Object.entries(statusLabels).map(([k, v]) => ({ value: k, label: v }))}
            />
            <Input prefix={<SearchOutlined />} placeholder="搜索..." style={{ width: 180 }} />
            <Button icon={<ReloadOutlined />} onClick={loadData}>刷新</Button>
            <Button type="primary" icon={<PlusOutlined />}>新建演练</Button>
          </Space>
        }
      >
        <Spin spinning={loading}>
          <Table dataSource={filtered} columns={columns} rowKey="drill_id" pagination={{ pageSize: 10 }} size="middle" />
        </Spin>
      </Card>

      <Drawer
        title={`演练详情: ${detail?.name}`}
        open={!!detail}
        onClose={() => setDetail(null)}
        width={600}
      >
        {detail && (
          <Space direction="vertical" size="large" style={{ width: '100%' }}>
            <Descriptions column={2} size="small" bordered>
              <Descriptions.Item label="演练 ID" span={2}>
                <Text code>{detail.drill_id}</Text>
              </Descriptions.Item>
              <Descriptions.Item label="状态">
                <Badge status={statusColors[detail.status] as any} text={statusLabels[detail.status]} />
              </Descriptions.Item>
              <Descriptions.Item label="目标命名空间">
                <Tag color="blue">{detail.target_namespace}</Tag>
              </Descriptions.Item>
              <Descriptions.Item label="创建者">{detail.created_by}</Descriptions.Item>
              <Descriptions.Item label="实验数量">{detail.experiment_count}</Descriptions.Item>
              <Descriptions.Item label="创建时间">{detail.created_at}</Descriptions.Item>
              {detail.started_at && <Descriptions.Item label="开始时间">{detail.started_at}</Descriptions.Item>}
              {detail.ended_at && <Descriptions.Item label="结束时间">{detail.ended_at}</Descriptions.Item>}
            </Descriptions>

            {detail.error_message && (
              <Card size="small" style={{ borderColor: '#ff4d4f' }}>
                <Text type="danger">{detail.error_message}</Text>
              </Card>
            )}

            <Card size="small" title="参与 Agent">
              <Space>
                {detail.agents_involved.map(a => (
                  <Tag key={a} color="blue">{a}</Tag>
                ))}
              </Space>
            </Card>

            {detail.phases.length > 0 && (
              <Card size="small" title="执行阶段">
                <Steps
                  direction="vertical"
                  size="small"
                  current={detail.phases.findIndex(p => p.status === 'running')}
                  items={detail.phases.map(p => ({
                    title: phaseLabels[p.name] || p.name,
                    status: p.status === 'completed' ? 'finish' : p.status === 'running' ? 'process' : p.status === 'failed' ? 'error' : 'wait',
                    description: p.started_at
                      ? `${p.started_at.split('T')[1]?.replace('Z', '') || ''}${p.ended_at ? ' -> ' + (p.ended_at.split('T')[1]?.replace('Z', '') || '') : ' (进行中)'}`
                      : undefined,
                  }))}
                />
              </Card>
            )}
          </Space>
        )}
      </Drawer>
    </>
  );
}
