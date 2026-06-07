import { useState, useEffect, useCallback } from 'react';
import { Card, Table, Tag, Space, Typography, Badge, Button, Select, Input, Drawer, Descriptions, List, Spin, message } from 'antd';
import { DeploymentUnitOutlined, SearchOutlined, ReloadOutlined, EyeOutlined } from '@ant-design/icons';
import type { K8sPod } from '@/types';
import { listPods, listNamespaces } from '@/services/api';

const { Text } = Typography;

const statusColors: Record<string, string> = {
  Running: 'success', Pending: 'warning', Failed: 'error', Succeeded: 'default',
  CrashLoopBackOff: 'error', ImagePullBackOff: 'warning', ContainerCreating: 'processing',
};

export default function Pods() {
  const [pods, setPods] = useState<K8sPod[]>([]);
  const [namespaces, setNamespaces] = useState<string[]>([]);
  const [nsFilter, setNsFilter] = useState<string>('');
  const [detailPod, setDetailPod] = useState<K8sPod | null>(null);
  const [loading, setLoading] = useState(true);

  const loadData = useCallback(async () => {
    setLoading(true);
    try {
      const [p, ns] = await Promise.all([
        listPods(nsFilter || undefined),
        namespaces.length ? Promise.resolve(namespaces.map(n => ({ name: n }))) : listNamespaces(),
      ]);
      setPods(p);
      if (!namespaces.length) setNamespaces((ns as any[]).map(n => n.name));
    } catch (e: any) {
      message.error('加载 Pod 数据失败: ' + e.message);
    } finally {
      setLoading(false);
    }
  }, [nsFilter]);

  useEffect(() => { loadData(); }, [loadData]);

  const columns = [
    {
      title: 'Pod 名称', dataIndex: 'name', key: 'name',
      render: (v: string, r: K8sPod) => (
        <Button type="link" size="small" onClick={() => setDetailPod(r)}>
          <Text strong style={{ fontSize: 12 }}>{v}</Text>
        </Button>
      ),
    },
    { title: '命名空间', dataIndex: 'namespace', key: 'ns', render: (v: string) => <Tag>{v}</Tag> },
    {
      title: '状态', dataIndex: 'status', key: 'status',
      render: (v: string) => <Badge status={statusColors[v] as any} text={v} />,
    },
    { title: 'Ready', dataIndex: 'ready', key: 'ready', align: 'center' as const },
    { title: '重启', dataIndex: 'restarts', key: 'restarts', align: 'center' as const,
      render: (v: number) => v > 0 ? <Text type="warning">{v}</Text> : v },
    { title: 'Node', dataIndex: 'node', key: 'node', render: (v: string) => <Text type="secondary">{v}</Text> },
    { title: 'IP', dataIndex: 'ip', key: 'ip', render: (v: string) => <Text code style={{ fontSize: 11 }}>{v}</Text> },
    { title: 'Age', dataIndex: 'age', key: 'age' },
    {
      title: '', key: 'action',
      render: (_: unknown, r: K8sPod) => (
        <Button type="text" size="small" icon={<EyeOutlined />} onClick={() => setDetailPod(r)} />
      ),
    },
  ];

  return (
    <>
      <Card
        title={<><DeploymentUnitOutlined /> Pods</>}
        extra={
          <Space>
            <Select
              allowClear placeholder="命名空间"
              style={{ width: 200 }}
              value={nsFilter || undefined}
              onChange={(v) => setNsFilter(v || '')}
              options={namespaces.map(ns => ({ value: ns, label: ns }))}
            />
            <Input prefix={<SearchOutlined />} placeholder="搜索..." style={{ width: 180 }} />
            <Button icon={<ReloadOutlined />} onClick={loadData}>刷新</Button>
          </Space>
        }
      >
        <Spin spinning={loading}>
          <Table dataSource={pods} columns={columns} rowKey="name" pagination={{ pageSize: 20 }} size="small" />
        </Spin>
      </Card>

      <Drawer
        title={`Pod: ${detailPod?.name}`}
        open={!!detailPod}
        onClose={() => setDetailPod(null)}
        width={560}
      >
        {detailPod && (
          <Space direction="vertical" size="middle" style={{ width: '100%' }}>
            <Descriptions column={2} size="small" bordered>
              <Descriptions.Item label="命名空间">{detailPod.namespace}</Descriptions.Item>
              <Descriptions.Item label="状态"><Badge status={statusColors[detailPod.status] as any} text={detailPod.status} /></Descriptions.Item>
              <Descriptions.Item label="Node">{detailPod.node}</Descriptions.Item>
              <Descriptions.Item label="IP">{detailPod.ip}</Descriptions.Item>
              <Descriptions.Item label="Ready">{detailPod.ready}</Descriptions.Item>
              <Descriptions.Item label="重启次数">{detailPod.restarts}</Descriptions.Item>
            </Descriptions>
            <Card size="small" title="Labels">
              <Space wrap>
                {Object.entries(detailPod.labels).map(([k, v]) => (
                  <Tag key={k}>{k}={v}</Tag>
                ))}
              </Space>
            </Card>
            <Card size="small" title="Containers">
              <List
                dataSource={detailPod.containers}
                renderItem={(c) => (
                  <List.Item>
                    <List.Item.Meta
                      title={<Text strong>{c.name}</Text>}
                      description={
                        <Space direction="vertical" size={2}>
                          <Text type="secondary" style={{ fontSize: 12 }}>Image: {c.image}</Text>
                          <Space>
                            <Badge status={c.ready ? 'success' : 'error'} text={c.ready ? 'Ready' : 'Not Ready'} />
                            <Text type="secondary">Restarts: {c.restart_count}</Text>
                          </Space>
                        </Space>
                      }
                    />
                  </List.Item>
                )}
              />
            </Card>
          </Space>
        )}
      </Drawer>
    </>
  );
}
