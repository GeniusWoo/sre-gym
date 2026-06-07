import { useState, useEffect, useCallback } from 'react';
import {
  Card, Table, Tag, Space, Typography, Badge, Button, Input, Drawer,
  Descriptions, Progress, Tooltip, Spin, message,
} from 'antd';
import {
  ClusterOutlined, SearchOutlined, ReloadOutlined, EyeOutlined,
  ColumnWidthOutlined, RollbackOutlined,
} from '@ant-design/icons';
import type { K8sDeployment } from '@/types';
import { listDeployments } from '@/services/api';

const { Text } = Typography;

export default function Deployments() {
  const [data, setData] = useState<K8sDeployment[]>([]);
  const [loading, setLoading] = useState(true);
  const [detail, setDetail] = useState<K8sDeployment | null>(null);

  const loadData = useCallback(async () => {
    setLoading(true);
    try {
      setData(await listDeployments());
    } catch (e: any) {
      message.error('加载 Deployment 失败: ' + e.message);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { loadData(); }, [loadData]);

  const columns = [
    {
      title: 'Deployment', dataIndex: 'name', key: 'name',
      render: (v: string, r: K8sDeployment) => (
        <Button type="link" size="small" onClick={() => setDetail(r)}>
          <Text strong>{v}</Text>
        </Button>
      ),
    },
    { title: '命名空间', dataIndex: 'namespace', key: 'ns', render: (v: string) => <Tag>{v}</Tag> },
    {
      title: '副本状态', key: 'replicas',
      render: (_: unknown, r: K8sDeployment) => {
        const pct = r.replicas > 0 ? (r.ready_replicas / r.replicas) * 100 : 0;
        return (
          <Space>
            <Progress
              percent={pct} steps={r.replicas} size="small"
              strokeColor={pct === 100 ? '#52c41a' : '#faad14'}
              style={{ width: 80 }}
            />
            <Text style={{ fontSize: 12 }}>{r.ready_replicas}/{r.replicas}</Text>
          </Space>
        );
      },
    },
    {
      title: '策略', dataIndex: 'strategy', key: 'strategy',
      render: (v: string) => <Tag color={v === 'RollingUpdate' ? 'blue' : 'orange'}>{v}</Tag>,
    },
    {
      title: '镜像', key: 'image',
      render: (_: unknown, r: K8sDeployment) => (
        <Tooltip title={r.containers.map(c => c.image).join(', ')}>
          <Text code style={{ fontSize: 11 }}>
            {r.containers[0]?.image}
            {r.containers.length > 1 ? ` (+${r.containers.length - 1})` : ''}
          </Text>
        </Tooltip>
      ),
    },
    { title: 'Age', dataIndex: 'age', key: 'age' },
    {
      title: '操作', key: 'action',
      render: (_: unknown, r: K8sDeployment) => (
        <Space>
          <Tooltip title="详情"><Button type="text" size="small" icon={<EyeOutlined />} onClick={() => setDetail(r)} /></Tooltip>
          <Tooltip title="扩缩容"><Button type="text" size="small" icon={<ColumnWidthOutlined />} /></Tooltip>
          <Tooltip title="回滚"><Button type="text" size="small" icon={<RollbackOutlined />} /></Tooltip>
        </Space>
      ),
    },
  ];

  return (
    <>
      <Card
        title={<><ClusterOutlined /> Deployments</>}
        extra={
          <Space>
            <Input prefix={<SearchOutlined />} placeholder="搜索..." style={{ width: 200 }} />
            <Button icon={<ReloadOutlined />} onClick={loadData}>刷新</Button>
          </Space>
        }
      >
        <Spin spinning={loading}>
          <Table dataSource={data} columns={columns} rowKey={(r) => `${r.namespace}/${r.name}`} pagination={false} size="middle" />
        </Spin>
      </Card>

      <Drawer
        title={`Deployment: ${detail?.name}`}
        open={!!detail}
        onClose={() => setDetail(null)}
        width={580}
      >
        {detail && (
          <Space direction="vertical" size="middle" style={{ width: '100%' }}>
            <Descriptions column={2} size="small" bordered>
              <Descriptions.Item label="命名空间">{detail.namespace}</Descriptions.Item>
              <Descriptions.Item label="策略">{detail.strategy}</Descriptions.Item>
              <Descriptions.Item label="期望副本">{detail.replicas}</Descriptions.Item>
              <Descriptions.Item label="就绪副本">{detail.ready_replicas}</Descriptions.Item>
              <Descriptions.Item label="已更新">{detail.updated_replicas}</Descriptions.Item>
              <Descriptions.Item label="可用">{detail.available_replicas}</Descriptions.Item>
            </Descriptions>
            <Card size="small" title="Labels">
              <Space wrap>
                {Object.entries(detail.labels).map(([k, v]) => (
                  <Tag key={k}>{k}={v}</Tag>
                ))}
              </Space>
            </Card>
            <Card size="small" title="Conditions">
              {detail.conditions.map((c, i) => (
                <div key={i} style={{ marginBottom: 8 }}>
                  <Space>
                    <Badge status={c.status === 'True' ? 'success' : 'error'} />
                    <Text strong>{c.type}</Text>
                    <Text type="secondary">-- {c.reason}</Text>
                  </Space>
                  <div style={{ marginLeft: 20 }}>
                    <Text type="secondary" style={{ fontSize: 12 }}>{c.message}</Text>
                  </div>
                </div>
              ))}
            </Card>
            <Card size="small" title="Containers">
              {detail.containers.map((c, i) => (
                <div key={i} style={{ marginBottom: 4 }}>
                  <Text strong>{c.name}</Text>
                  <Text type="secondary" style={{ marginLeft: 8, fontSize: 12 }}>{c.image}</Text>
                </div>
              ))}
            </Card>
          </Space>
        )}
      </Drawer>
    </>
  );
}
