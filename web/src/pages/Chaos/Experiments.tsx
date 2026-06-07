import { useState, useEffect, useCallback } from 'react';
import {
  Card, Table, Tag, Space, Typography, Badge, Button, Input, Select,
  Drawer, Descriptions, Row, Col, Statistic, Timeline, Alert, Spin, message,
} from 'antd';
import {
  ThunderboltOutlined, SearchOutlined, ReloadOutlined, EyeOutlined,
  StopOutlined, CheckCircleOutlined, CloseCircleOutlined,
  ClockCircleOutlined, ExclamationCircleOutlined,
} from '@ant-design/icons';
import type { ChaosExperiment, FaultType } from '@/types';
import { listExperiments } from '@/services/api';

const { Text } = Typography;

const phaseColors: Record<string, string> = {
  Running: 'processing', Finished: 'success', Failed: 'error', Waiting: 'warning', Paused: 'default',
};
const phaseLabels: Record<string, string> = {
  Running: '运行中', Finished: '已完成', Failed: '失败', Waiting: '等待中', Paused: '已暂停',
};
const faultTypeColors: Record<string, string> = {
  NETWORK_DELAY: 'orange', NETWORK_LOSS: 'red', NETWORK_PARTITION: 'volcano',
  POD_FAILURE: 'magenta', POD_KILL: 'magenta', CONTAINER_KILL: 'magenta',
  CPU_STRESS: 'purple', MEMORY_STRESS: 'purple',
};
const faultTypeLabels: Record<string, string> = {
  NETWORK_DELAY: '网络延迟', NETWORK_LOSS: '丢包', NETWORK_PARTITION: '网络分区',
  POD_FAILURE: 'Pod故障', POD_KILL: 'Pod Kill', CONTAINER_KILL: '容器Kill',
  CPU_STRESS: 'CPU压力', MEMORY_STRESS: '内存压力',
};

export default function Experiments() {
  const [experiments, setExperiments] = useState<ChaosExperiment[]>([]);
  const [loading, setLoading] = useState(true);
  const [detail, setDetail] = useState<ChaosExperiment | null>(null);
  const [phaseFilter, setPhaseFilter] = useState<string>('');

  const loadData = useCallback(async () => {
    setLoading(true);
    try {
      setExperiments(await listExperiments());
    } catch (e: any) {
      message.error('加载实验列表失败: ' + e.message);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { loadData(); }, [loadData]);

  const filtered = phaseFilter ? experiments.filter(e => e.phase === phaseFilter) : experiments;
  const runningCount = experiments.filter(e => e.phase === 'Running').length;
  const finishedCount = experiments.filter(e => e.phase === 'Finished').length;
  const failedCount = experiments.filter(e => e.phase === 'Failed').length;

  const columns = [
    {
      title: '实验 ID', dataIndex: 'experiment_id', key: 'id',
      render: (v: string, r: ChaosExperiment) => (
        <Button type="link" size="small" onClick={() => setDetail(r)}>
          <Text code style={{ fontSize: 11 }}>{v}</Text>
        </Button>
      ),
    },
    {
      title: '故障类型', dataIndex: 'fault_type', key: 'type',
      render: (v: FaultType) => (
        <Tag color={faultTypeColors[v]} icon={<ThunderboltOutlined />}>
          {faultTypeLabels[v] || v}
        </Tag>
      ),
    },
    {
      title: '阶段', dataIndex: 'phase', key: 'phase',
      render: (v: string) => <Badge status={phaseColors[v] as any} text={phaseLabels[v] || v} />,
    },
    {
      title: '目标', key: 'target',
      render: (_: unknown, r: ChaosExperiment) => (
        <Space direction="vertical" size={0}>
          <Tag>{r.target_namespace}</Tag>
          <Text type="secondary" style={{ fontSize: 10 }}>
            {Object.entries(r.target_selector).map(([k, v]) => `${k}=${v}`).join(', ')}
          </Text>
        </Space>
      ),
    },
    {
      title: 'CRD', dataIndex: 'crd_kind', key: 'crd',
      render: (v: string) => <Tag color="geekblue">{v}</Tag>,
    },
    {
      title: '持续时间', dataIndex: 'duration', key: 'dur',
    },
    {
      title: '演练 ID', dataIndex: 'drill_id', key: 'drill',
      render: (v: string) => <Text type="secondary" style={{ fontSize: 10 }}>{v}</Text>,
    },
    {
      title: '操作', key: 'action',
      render: (_: unknown, r: ChaosExperiment) => (
        <Space>
          <Button type="text" size="small" icon={<EyeOutlined />} onClick={() => setDetail(r)} />
          {r.phase === 'Running' && (
            <Button type="text" size="small" danger icon={<StopOutlined />} />
          )}
        </Space>
      ),
    },
  ];

  return (
    <>
      <Space direction="vertical" size="large" style={{ width: '100%' }}>
        {/* Stats */}
        <Row gutter={16}>
          <Col span={6}>
            <Card size="small">
              <Statistic title="总实验数" value={experiments.length} prefix={<ThunderboltOutlined />} />
            </Card>
          </Col>
          <Col span={6}>
            <Card size="small">
              <Statistic title="运行中" value={runningCount} valueStyle={{ color: '#1677ff' }} prefix={<ClockCircleOutlined />} />
            </Card>
          </Col>
          <Col span={6}>
            <Card size="small">
              <Statistic title="已完成" value={finishedCount} valueStyle={{ color: '#52c41a' }} prefix={<CheckCircleOutlined />} />
            </Card>
          </Col>
          <Col span={6}>
            <Card size="small">
              <Statistic title="失败" value={failedCount} valueStyle={{ color: '#ff4d4f' }} prefix={<CloseCircleOutlined />} />
            </Card>
          </Col>
        </Row>

        <Card
          title={<><ThunderboltOutlined /> Chaos 实验</>}
          extra={
            <Space>
              <Select
                allowClear placeholder="阶段"
                style={{ width: 120 }}
                value={phaseFilter || undefined}
                onChange={(v) => setPhaseFilter(v || '')}
                options={Object.entries(phaseLabels).map(([k, v]) => ({ value: k, label: v }))}
              />
              <Input prefix={<SearchOutlined />} placeholder="搜索..." style={{ width: 180 }} />
              <Button icon={<ReloadOutlined />} onClick={loadData}>刷新</Button>
            </Space>
          }
        >
          <Spin spinning={loading}>
            <Table dataSource={filtered} columns={columns} rowKey="experiment_id" pagination={{ pageSize: 10 }} size="middle" />
          </Spin>
        </Card>
      </Space>

      {/* Detail Drawer */}
      <Drawer
        title={`实验详情: ${detail?.experiment_id}`}
        open={!!detail}
        onClose={() => setDetail(null)}
        width={620}
      >
        {detail && (
          <Space direction="vertical" size="large" style={{ width: '100%' }}>
            <Descriptions column={2} size="small" bordered>
              <Descriptions.Item label="实验 ID" span={2}>
                <Text code>{detail.experiment_id}</Text>
              </Descriptions.Item>
              <Descriptions.Item label="故障类型">
                <Tag color={faultTypeColors[detail.fault_type]} icon={<ThunderboltOutlined />}>
                  {faultTypeLabels[detail.fault_type]}
                </Tag>
              </Descriptions.Item>
              <Descriptions.Item label="阶段">
                <Badge status={phaseColors[detail.phase] as any} text={phaseLabels[detail.phase]} />
              </Descriptions.Item>
              <Descriptions.Item label="目标命名空间">
                <Tag color="blue">{detail.target_namespace}</Tag>
              </Descriptions.Item>
              <Descriptions.Item label="CRD">
                <Tag color="geekblue">{detail.crd_kind}</Tag>
                <Text type="secondary" style={{ fontSize: 11, marginLeft: 4 }}>{detail.crd_name}</Text>
              </Descriptions.Item>
              <Descriptions.Item label="持续时间">{detail.duration}</Descriptions.Item>
              <Descriptions.Item label="演练 ID">
                <Text code style={{ fontSize: 11 }}>{detail.drill_id}</Text>
              </Descriptions.Item>
              {detail.started_at && <Descriptions.Item label="开始时间">{detail.started_at}</Descriptions.Item>}
              {detail.ended_at && <Descriptions.Item label="结束时间">{detail.ended_at}</Descriptions.Item>}
            </Descriptions>

            {detail.error_message && (
              <Alert type="error" message="错误信息" description={detail.error_message} showIcon />
            )}

            {/* Params */}
            <Card size="small" title="故障参数">
              {Object.keys(detail.params).length > 0 ? (
                <Descriptions column={2} size="small">
                  {Object.entries(detail.params).map(([k, v]) => (
                    <Descriptions.Item key={k} label={k}>
                      <Text code>{String(v)}</Text>
                    </Descriptions.Item>
                  ))}
                </Descriptions>
              ) : (
                <Text type="secondary">无额外参数</Text>
              )}
            </Card>

            {/* Selector */}
            <Card size="small" title="Target Selector">
              <Space wrap>
                {Object.entries(detail.target_selector).map(([k, v]) => (
                  <Tag key={k} color="geekblue">{k}={v}</Tag>
                ))}
              </Space>
            </Card>

            {/* Guardrail Checks */}
            {detail.guardrail_checks && (
              <Card size="small" title="Guardrail 安全检查">
                <Timeline
                  items={detail.guardrail_checks.map(gc => ({
                    color: gc.passed ? 'green' : 'red',
                    dot: gc.passed ? <CheckCircleOutlined /> : <ExclamationCircleOutlined />,
                    children: (
                      <Space>
                        <Text strong>{gc.rule}</Text>
                        {gc.detail && <Text type="secondary">({gc.detail})</Text>}
                        <Tag color={gc.passed ? 'success' : 'error'}>{gc.passed ? 'PASS' : 'FAIL'}</Tag>
                      </Space>
                    ),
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
