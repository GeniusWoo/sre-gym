import { useState } from 'react';
import { Outlet, useNavigate, useLocation } from 'react-router-dom';
import { Layout, Menu, Typography, theme } from 'antd';
import {
  DashboardOutlined,
  RobotOutlined,
  MessageOutlined,
  SettingOutlined,
  ApiOutlined,
  ToolOutlined,
  CloudServerOutlined,
  AppstoreOutlined,
  DeploymentUnitOutlined,
  LinkOutlined,
  ClusterOutlined,
  ExperimentOutlined,
  ThunderboltOutlined,
  AimOutlined,
} from '@ant-design/icons';
import type { MenuProps } from 'antd';

const { Sider, Content, Header } = Layout;
const { Title } = Typography;

type MenuItem = Required<MenuProps>['items'][number];

const menuItems: MenuItem[] = [
  {
    key: '/dashboard',
    icon: <DashboardOutlined />,
    label: '总览',
  },
  {
    key: 'agent-group',
    icon: <RobotOutlined />,
    label: 'Agent 智能体',
    children: [
      { key: '/agent/chat', icon: <MessageOutlined />, label: '对话交互' },
      { key: '/agent/config', icon: <SettingOutlined />, label: 'Agent 配置' },
      { key: '/agent/models', icon: <ApiOutlined />, label: '模型管理' },
      { key: '/agent/tools', icon: <ToolOutlined />, label: '工具注册表' },
    ],
  },
  {
    key: '/drills',
    icon: <AimOutlined />,
    label: '演练管理',
  },
  {
    key: 'k8s-group',
    icon: <CloudServerOutlined />,
    label: 'K8s 资源',
    children: [
      { key: '/resources/namespaces', icon: <AppstoreOutlined />, label: '命名空间' },
      { key: '/resources/pods', icon: <DeploymentUnitOutlined />, label: 'Pods' },
      { key: '/resources/deployments', icon: <ClusterOutlined />, label: 'Deployments' },
      { key: '/resources/services', icon: <LinkOutlined />, label: 'Services' },
      { key: '/resources/nodes', icon: <CloudServerOutlined />, label: 'Nodes' },
    ],
  },
  {
    key: 'chaos-group',
    icon: <ThunderboltOutlined />,
    label: 'Chaos 故障注入',
    children: [
      { key: '/chaos/experiments', icon: <ExperimentOutlined />, label: '实验列表' },
    ],
  },
];

export default function MainLayout() {
  const [collapsed, setCollapsed] = useState(false);
  const navigate = useNavigate();
  const location = useLocation();
  const { token } = theme.useToken();

  const onClick: MenuProps['onClick'] = (e) => {
    navigate(e.key);
  };

  // Derive which keys should be open
  const openKeys = menuItems
    .filter((m: any) => m.children?.some((c: any) => location.pathname.startsWith(c.key)))
    .map((m: any) => m.key);

  return (
    <Layout style={{ minHeight: '100vh' }}>
      <Sider
        collapsible
        collapsed={collapsed}
        onCollapse={setCollapsed}
        width={220}
        style={{ borderRight: `1px solid ${token.colorBorderSecondary}` }}
      >
        <div style={{
          height: 56,
          display: 'flex',
          alignItems: 'center',
          justifyContent: collapsed ? 'center' : 'flex-start',
          padding: collapsed ? 0 : '0 20px',
          gap: 10,
        }}>
          <ThunderboltOutlined style={{ fontSize: 22, color: token.colorPrimary }} />
          {!collapsed && (
            <Title level={5} style={{ margin: 0, color: token.colorPrimary, whiteSpace: 'nowrap' }}>
              SRE Gym
            </Title>
          )}
        </div>
        <Menu
          mode="inline"
          selectedKeys={[location.pathname]}
          defaultOpenKeys={openKeys as string[]}
          items={menuItems}
          onClick={onClick}
          style={{ borderRight: 0 }}
        />
      </Sider>
      <Layout>
        <Header style={{
          padding: '0 24px',
          background: token.colorBgContainer,
          borderBottom: `1px solid ${token.colorBorderSecondary}`,
          display: 'flex',
          alignItems: 'center',
          height: 56,
        }}>
          <Title level={4} style={{ margin: 0 }}>
            SRE 健身房 · 管理控制台
          </Title>
        </Header>
        <Content style={{ margin: 16, overflow: 'auto' }}>
          <Outlet />
        </Content>
      </Layout>
    </Layout>
  );
}
