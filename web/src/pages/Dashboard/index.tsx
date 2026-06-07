import { useEffect, useState } from 'react';
import { Row, Col, Card, Statistic, Tag, Table, Space, Typography, Badge, List, Spin, Alert } from 'antd';
import {
  CloudServerOutlined,
  ThunderboltOutlined,
  ExperimentOutlined,
  RobotOutlined,
  CheckCircleOutlined,
  CloseCircleOutlined,
  AppstoreOutlined,
  AimOutlined,
} from '@ant-design/icons';
import type { SystemStatus, Drill } from '@/types';
import { getDashboard, listDrills } from '@/services/api';

const { Text } = Typography;

const statusColorMap: Record<string, string> = {
  running: 'processing',
  completed: 'success',
  failed: 'error',
  pending: 'default',
};

export default function Dashboard() {
  const [status, setStatus] = useState<SystemStatus | null>(null);
  const [drills, setDrills] = useState<Drill[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    async function load() {
      try {
        const [s, d] = await Promise.all([getDashboard(), listDrills()]);
        if (!cancelled) {
          setStatus(s);
          setDrills(d);
        }
      } catch (e: any) {
        if (!cancelled) setError(e.message ?? 'Failed to load dashboard');
      } finally {
        if (!cancelled) setLoading(false);
      }
    }
    load();
    return () => { cancelled = true; };
  }, []);

  if (loading) return <Spin size="large" style={{ display: 'block', margin: '80px auto' }} />;
  if (error) return <Alert type="error" message="Dashboard load failed" description={error} showIcon />;
  if (!status) return null;

  return (
    <Space direction="vertical" size="large" style={{ width: '100%' }}>
      {/* KPI Cards */}
      <Row gutter={[16, 16]}>
        <Col xs={24} sm={12} lg={6}>
          <Card><Statistic title="集群节点" value={status.node_count} prefix={<CloudServerOutlined />} suffix="/ Ready" /></Card>
        </Col>
        <Col xs={24} sm={12} lg={6}>
          <Card><Statistic title="命名空间" value={status.namespace_count} prefix={<AppstoreOutlined />} /></Card>
        </Col>
        <Col xs={24} sm={12} lg={6}>
          <Card><Statistic title="进行中演练" value={status.running_drills} prefix={<AimOutlined />} valueStyle={{ color: '#1677ff' }} /></Card>
        </Col>
        <Col xs={24} sm={12} lg={6}>
          <Card><Statistic title="活跃故障实验" value={status.active_experiments} prefix={<ThunderboltOutlined />} valueStyle={{ color: '#faad14' }} /></Card>
        </Col>
      </Row>

      <Row gutter={[16, 16]}>
        {/* Platform Services */}
        <Col xs={24} lg={12}>
          <Card title={<><RobotOutlined /> 平台服务状态</>} size="small">
            <List
              dataSource={status.services}
              renderItem={(svc) => (
                <List.Item>
                  <List.Item.Meta
                    avatar={svc.ready
                      ? <CheckCircleOutlined style={{ color: '#52c41a', fontSize: 18 }} />
                      : <CloseCircleOutlined style={{ color: '#ff4d4f', fontSize: 18 }} />
                    }
                    title={<Text strong>{svc.name}</Text>}
                    description={<Text type="secondary">{svc.namespace} &middot; {svc.replicas} &middot; {svc.version}</Text>}
                  />
                  <Badge status={svc.ready ? 'success' : 'error'} text={svc.ready ? '正常' : '异常'} />
                </List.Item>
              )}
            />
          </Card>
        </Col>

        {/* Recent Drills */}
        <Col xs={24} lg={12}>
          <Card title={<><ExperimentOutlined /> 最近演练</>} size="small">
            <Table
              dataSource={drills.slice(0, 5)}
              rowKey="drill_id"
              pagination={false}
              size="small"
              columns={[
                { title: '演练 ID', dataIndex: 'drill_id', key: 'id', ellipsis: true,
                  render: (v: string) => <Text code style={{ fontSize: 12 }}>{v}</Text> },
                { title: '状态', dataIndex: 'status', key: 'status',
                  render: (s: string) => <Tag color={statusColorMap[s]}>{s.toUpperCase()}</Tag> },
                { title: '命名空间', dataIndex: 'target_namespace', key: 'ns' },
                { title: '阶段数', key: 'phases', render: (_: unknown, r: Drill) => r.phases?.length ?? 0, align: 'center' as const },
                { title: '开始', dataIndex: 'created_at', key: 'started' },
              ]}
            />
          </Card>
        </Col>
      </Row>

      {/* Chaos Mesh Status */}
      <Card title={<><ThunderboltOutlined /> Chaos Mesh</>} size="small">
        <Row gutter={16}>
          <Col span={8}>
            <Statistic
              title="CRD 状态"
              value={status.chaos_mesh_ready ? 'Ready' : 'Not Ready'}
              valueStyle={{ color: status.chaos_mesh_ready ? '#52c41a' : '#ff4d4f' }}
            />
          </Col>
          <Col span={8}>
            <Statistic title="支持的故障类型" value={8} suffix="种" />
          </Col>
          <Col span={8}>
            <Statistic title="CRD 总数" value={23} />
          </Col>
        </Row>
      </Card>
    </Space>
  );
}
