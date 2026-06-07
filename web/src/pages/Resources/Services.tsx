import { useState, useEffect, useCallback } from 'react';
import {
  Card, Table, Tag, Space, Typography, Button, Input, Spin, message,
} from 'antd';
import { ApiOutlined, SearchOutlined, ReloadOutlined } from '@ant-design/icons';
import type { K8sService } from '@/types';
import { listServices } from '@/services/api';

const { Text } = Typography;

const typeColors: Record<string, string> = {
  ClusterIP: 'blue', NodePort: 'green', LoadBalancer: 'purple', ExternalName: 'orange',
};

export default function Services() {
  const [data, setData] = useState<K8sService[]>([]);
  const [loading, setLoading] = useState(true);

  const loadData = useCallback(async () => {
    setLoading(true);
    try {
      setData(await listServices());
    } catch (e: any) {
      message.error('加载 Service 失败: ' + e.message);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { loadData(); }, [loadData]);

  const columns = [
    {
      title: 'Service', dataIndex: 'name', key: 'name',
      render: (v: string) => <Text strong>{v}</Text>,
    },
    { title: '命名空间', dataIndex: 'namespace', key: 'ns', render: (v: string) => <Tag>{v}</Tag> },
    {
      title: '类型', dataIndex: 'type', key: 'type',
      render: (v: string) => <Tag color={typeColors[v]}>{v}</Tag>,
    },
    {
      title: 'Cluster IP', dataIndex: 'cluster_ip', key: 'ip',
      render: (v: string) => <Text code style={{ fontSize: 11 }}>{v}</Text>,
    },
    {
      title: '端口', dataIndex: 'ports', key: 'ports',
      render: (ports: K8sService['ports']) => (
        <Space wrap size={4}>
          {ports.map((p, i) => (
            <Tag key={i} style={{ fontSize: 11 }}>
              {p.name ? `${p.name}: ` : ''}{p.port}{'→'}{p.target_port}
              {p.node_port ? ` (NodePort:${p.node_port})` : ''}
            </Tag>
          ))}
        </Space>
      ),
    },
    {
      title: 'Selector', dataIndex: 'selector', key: 'sel',
      render: (sel: Record<string, string>) => (
        <Space wrap size={4}>
          {Object.entries(sel).map(([k, v]) => (
            <Tag key={k} color="geekblue" style={{ fontSize: 10 }}>{k}={v}</Tag>
          ))}
        </Space>
      ),
    },
    { title: 'Age', dataIndex: 'age', key: 'age' },
  ];

  return (
    <Card
      title={<><ApiOutlined /> Services</>}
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
  );
}
