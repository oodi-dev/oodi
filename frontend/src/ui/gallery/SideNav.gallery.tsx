import { CircleAlert, Ellipsis, Layers, Settings, Terminal } from 'lucide-react';
import { useState } from 'react';
import { MemoryRouter } from 'react-router-dom';
import { Badge, CornerCount } from '../Badge';
import { Button, IconButton } from '../Button';
import { Menu, MenuItem } from '../Menu';
import { NavDivider, NavItem, NavSection, SideNav, useRail } from '../SideNav';
import { Text } from '../Text';

function Items({ armed }: { armed: boolean }) {
  const rail = useRail();
  return (
    <>
      <NavSection title="Pages">
        <NavItem
          to="/needs-you"
          label="Needs you"
          armedKey={armed ? 'n' : undefined}
          details="2 waiting"
          icon={
            <CornerCount count={rail ? 2 : 0}>
              <CircleAlert />
            </CornerCount>
          }
          meta={<Badge variant="warning">2</Badge>}
        />
        <NavItem
          to="/epics"
          label="Epics"
          armedKey={armed ? 'shift+up' : undefined}
          details="4 open"
          tooltip="4 open"
          icon={<Layers />}
          meta={<Text color="secondary">4</Text>}
        />
        <NavItem to="/s" label="Sessions" armedKey={armed ? 'a' : undefined} icon={<Terminal />} selected />
      </NavSection>
      <NavDivider className="mt-2 mb-1" />
      {!rail && (
        <NavSection title="Recent" shown>
          <NavItem to="/s/acme-api" mono size="sm" label="acme-api:server" />
          <NavItem to="/s/website" mono size="sm" label="website:a window with a name that does not fit" />
        </NavSection>
      )}
    </>
  );
}

function Actions() {
  const rail = useRail();
  return (
    <>
      <IconButton size="sm" label="Settings" icon={<Settings />} />
      <Menu
        label="More"
        side={rail ? 'right' : 'top'}
        align="end"
        trigger={<IconButton size="sm" label="More" icon={<Ellipsis />} />}
      >
        <MenuItem>Key bindings</MenuItem>
      </Menu>
    </>
  );
}

export default function SideNavs() {
  const [collapsed, setCollapsed] = useState([false, true]);
  const [armed, setArmed] = useState(false);
  const [open, setOpen] = useState(false);
  const shared = {
    header: <Text weight="semibold">oodi</Text>,
    footer: <Text variant="supporting">Status</Text>,
    actions: <Actions />,
    children: <Items armed={armed} />,
  };
  return (
    <MemoryRouter>
      <div className="flex h-120 flex-wrap gap-6 overflow-hidden">
        {collapsed.map((value, i) => (
          <SideNav
            key={i}
            {...shared}
            aria-label={i ? 'As a rail' : 'As a list'}
            collapsed={value}
            onCollapsedChange={(next) => setCollapsed((all) => all.map((old, j) => (j === i ? next : old)))}
            drawer={null}
          />
        ))}
      </div>
      <Button className="self-start" aria-pressed={armed} onClick={() => setArmed(!armed)}>
        Arm prefix
      </Button>
      <Button className="self-start" onClick={() => setOpen(true)}>
        In a drawer
      </Button>
      <SideNav
        {...shared}
        collapsed={false}
        onCollapsedChange={() => {}}
        drawer={{ open, onClose: () => setOpen(false) }}
      />
    </MemoryRouter>
  );
}
