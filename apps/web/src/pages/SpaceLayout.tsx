import { Outlet } from 'react-router';
import { DocTree } from '../components/DocTree';
import { useCanEdit, useDocRef, useSpace } from '../space';

// Рабочее место проекта: слева во всю высоту дерево документов (одно и то же в main и в фиче), справа рабочая область.
export function SpaceLayout() {
  const ref = useDocRef();
  const space = useSpace(ref.spaceId);
  const canEdit = useCanEdit(ref);

  if (space.isPending) return <p className="page">Loading…</p>;
  if (space.error) return <p className="page error">{space.error.message}</p>;

  return (
    <div className="workspace">
      <aside className="sidebar">
        <DocTree key={ref.featureId ?? 'main'} docRef={ref} canEdit={canEdit} />
      </aside>
      <main className="work-area">
        <Outlet />
      </main>
    </div>
  );
}
