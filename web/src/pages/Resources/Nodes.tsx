import { useState, useEffect, useCallback } from 'react';
import {
  Card, Table, Tag, Space, Typography, Badge, Progress, Row, Col, Statistic, Descriptions, Spin, message,
} from 'antd';
import {
  HddOutlined, CheckCircleOutlined,
} from '@ant-design/icons';
import type { K8sNode } from '@/types';
import { listNodes } from '@/services/api';

const { Text } = Typography;

export default function Nodes() {
  const [nodes, setNodes] = useState<K8sNode[]>([]);
  const [loading, setLoading] = useState(true);

  const loadData = useCallback(async () => {
    setLoading(true);
    try {
      setNodes(await listNodes());
    } catch (e: any) {
      message.error('加载节点数据失败: ' + e.message);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { loadData(); }, [loadData]);

  const totalPods = nodes.reduce((s, n) => s + n.pod_count, 0);
  const readyCount = nodes.filter(n => n.status === 'Ready').length;

  const columns = [
    {
      title: 'Node', dataIndex: 'name', key: 'name',
      render: (v: string) => <Text strong>{v}</Text>,
    },
    {
      title: '状态', dataIndex: 'status', key: 'status',
      render: (v: string) => (
        <Badge status={v === 'Ready' ? 'success' : 'error'} text={v} />
      ),
    },
    {
      title: '角色', dataIndex: 'roles', key: 'roles',
      render: (roles: string[]) => (
        <Space>
          {roles.map(r => (
            <Tag key={r} color={r === 'control-plane' ? 'purple' : 'blue'}>{r}</Tag>
          ))}
        </Space>
      ),
    },
    {
      title: 'CPU', key: 'cpu',
      render: (_: unknown, r: K8sNode) => (
        <Space>
          <Progress
            type="circle" size={36} percent={r.cpu_usage_pct}
            strokeColor={r.cpu_usage_pct > 80 ? '#ff4d4f' : r.cpu_usage_pct > 60 ? '#faad14' : '#52c41a'}
          />
          <Text type="secondary" style={{ fontSize: 11 }}>{r.cpu_capacity} cores</Text>
        </Space>
      ),
    },
    {
      title: '内存', key: 'mem',
      render: (_: unknown, r: K8sNode) => (
        <Space>
          <Progress
            type="circle" size={36} percent={r.memory_usage_pct}
            strokeColor={r.memory_usage_pct > 80 ? '#ff4d4f' : r.memory_usage_pct > 60 ? '#faad14' : '#52c41a'}
          />
          <Text type="secondary" style={{ fontSize: 11 }}>{r.memory_capacity}</Text>
        </Space>
      ),
    },
    {
      title: 'Pods', key: 'pods',
      render: (_: unknown, r: K8sNode) => (
        <Text>{r.pod_count}/{r.pod_capacity}</Text>
      ),
    },
    {
      title: '容器运行时', dataIndex: 'container_runtime', key: 'runtime',
      render: (v: string) => <Text code style={{ fontSize: 11 }}>{v}</Text>,
    },
    { title: '版本', dataIndex: 'version', key: 'ver' },
    { title: 'Age', dataIndex: 'age', key: 'age' },
  ];

  return (
    <Space direction="vertical" size="large" style={{ width: '100%' }}>
      {/* Summary Cards */}
      <Row gutter={16}>
        <Col span={6}>
          <Card size="small">
            <Statistic title="节点总数" value={nodes.length} prefix={<HddOutlined />} />
          </Card>
        </Col>
        <Col span={6}>
          <Card size="small">
            <Statistic
              title="Ready 节点" value={readyCount}
              valueStyle={{ color: readyCount === nodes.length ? '#52c41a' : '#faad14' }}
              prefix={<CheckCircleOutlined />}
              suffix={`/ ${nodes.length}`}
            />
          </Card>
        </Col>
        <Col span={6}>
          <Card size="small">
            <Statistic title="运行 Pods" value={totalPods} prefix={<HddOutlined />} />
          </Card>
        </Col>
        <Col span={6}>
          <Card size="small">
            <Statistic
              title="平均 CPU"
              value={nodes.length ? Math.round(nodes.reduce((s, n) => s + n.cpu_usage_pct, 0) / nodes.length) : 0}
              suffix="%"
              valueStyle={{ color: '#1677ff' }}
            />
          </Card>
        </Col>
      </Row>

      <Card title={<><HddOutlined /> 集群节点</>}>
        <Spin spinning={loading}>
          <Table
            dataSource={nodes}
            columns={columns}
            rowKey="name"
            pagination={false}
            size="middle"
            expandable={{
              expandedRowRender: (r) => (
                <Descriptions column={4} size="small">
                  <Descriptions.Item label="OS">{r.os}</Descriptions.Item>
                  <Descriptions.Item label="Kernel">{r.kernel}</Descriptions.Item>
                  {r.conditions.map(c => (
                    <Descriptions.Item key={c.type} label={c.type}>
                      <Badge
                        status={c.type === 'Ready' ? (c.status === 'True' ? 'success' : 'error') : (c.status === 'False' ? 'success' : 'error')}
                        text={c.status}
                      />
                    </Descriptions.Item>
                  ))}
                </Descriptions>
              ),
            }}
          />
        </Spin>
      </Card>
    </Space>
  );
}
