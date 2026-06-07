import { useState, useEffect, useCallback } from 'react';
import { Card, Table, Tag, Space, Typography, Input, Spin, message } from 'antd';
import { ToolOutlined, SearchOutlined, ThunderboltOutlined, SafetyOutlined } from '@ant-design/icons';
import type { RegisteredTool } from '@/types';
import { listTools } from '@/services/api';

const { Text } = Typography;

const categoryColors: Record<string, string> = {
  fault_atom: 'volcano', fault_recovery: 'orange', query: 'blue', load_test: 'purple', load_control: 'cyan',
};

export default function ToolRegistry() {
  const [tools, setTools] = useState<RegisteredTool[]>([]);
  const [loading, setLoading] = useState(true);

  const loadData = useCallback(async () => {
    setLoading(true);
    try {
      setTools(await listTools());
    } catch (e: any) {
      message.error('加载工具注册表失败: ' + e.message);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { loadData(); }, [loadData]);

  const columns = [
    {
      title: '工具名称', dataIndex: 'tool_name', key: 'name',
      render: (v: string) => <Text code strong>{v}</Text>,
    },
    {
      title: '所属服务', dataIndex: 'owner_service', key: 'owner',
      render: (v: string) => <Tag>{v}</Tag>,
    },
    {
      title: '分类', dataIndex: 'category', key: 'cat',
      render: (v: string) => <Tag color={categoryColors[v] || 'default'}>{v}</Tag>,
    },
    {
      title: '破坏性', dataIndex: 'destructive', key: 'destr',
      render: (v: boolean) => v
        ? <Tag icon={<ThunderboltOutlined />} color="error">破坏性</Tag>
        : <Tag icon={<SafetyOutlined />} color="success">安全</Tag>,
    },
    {
      title: 'gRPC 方法', dataIndex: 'grpc_method', key: 'method',
      render: (v: string) => <Text code style={{ fontSize: 12 }}>{v}</Text>,
    },
    {
      title: 'Endpoint', dataIndex: 'endpoint', key: 'ep',
      render: (v: string) => <Text type="secondary" style={{ fontSize: 12 }}>{v}</Text>,
    },
  ];

  return (
    <Card
      title={<><ToolOutlined /> 工具注册表</>}
      extra={<Input prefix={<SearchOutlined />} placeholder="搜索工具..." style={{ width: 250 }} />}
    >
      <Spin spinning={loading}>
        <Table
          dataSource={tools}
          columns={columns}
          rowKey="tool_name"
          pagination={false}
          size="middle"
          expandable={{
            expandedRowRender: (r) => (
              <pre style={{ margin: 0, fontSize: 12 }}>
                {JSON.stringify(r.schema, null, 2)}
              </pre>
            ),
          }}
        />
      </Spin>
    </Card>
  );
}
