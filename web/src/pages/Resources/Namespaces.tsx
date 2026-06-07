import { useEffect, useState, useCallback } from 'react';
import { Card, Table, Tag, Space, Typography, Badge, Button, Input, Spin, message } from 'antd';
import { AppstoreOutlined, SearchOutlined, ReloadOutlined } from '@ant-design/icons';
import { useNavigate } from 'react-router-dom';
import type { K8sNamespace } from '@/types';
import { listNamespaces } from '@/services/api';

const { Text } = Typography;

export default function Namespaces() {
  const navigate = useNavigate();
  const [data, setData] = useState<K8sNamespace[]>([]);
  const [loading, setLoading] = useState(true);

  const loadData = useCallback(async () => {
    setLoading(true);
    try {
      setData(await listNamespaces());
    } catch (e: any) {
      message.error('加载命名空间失败: ' + e.message);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { loadData(); }, [loadData]);

  const columns = [
    {
      title: '命名空间', dataIndex: 'name', key: 'name',
      render: (v: string) => (
        <Button type="link" onClick={() => navigate(`/resources/pods?ns=${v}`)}>{v}</Button>
      ),
    },
    {
      title: '状态', dataIndex: 'status', key: 'status',
      render: (v: string) => <Badge status={v === 'Active' ? 'success' : 'error'} text={v} />,
    },
    { title: 'Pod 数量', dataIndex: 'pod_count', key: 'pods', align: 'center' as const },
    {
      title: '标签', dataIndex: 'labels', key: 'labels',
      render: (labels: Record<string, string>) => (
        <Space wrap size={4}>
          {Object.entries(labels).map(([k, v]) => (
            <Tag key={k} style={{ fontSize: 11 }}>{k}={v}</Tag>
          ))}
        </Space>
      ),
    },
    { title: '创建时间', dataIndex: 'created_at', key: 'age' },
  ];

  return (
    <Card
      title={<><AppstoreOutlined /> 命名空间</>}
      extra={
        <Space>
          <Input prefix={<SearchOutlined />} placeholder="过滤..." style={{ width: 200 }} />
          <Button icon={<ReloadOutlined />} onClick={loadData}>刷新</Button>
        </Space>
      }
    >
      <Spin spinning={loading}>
        <Table dataSource={data} columns={columns} rowKey="name" pagination={false} size="middle" />
      </Spin>
    </Card>
  );
}
