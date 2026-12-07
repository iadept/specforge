import type { TemplateListItemDto } from '@specforge/shared';
import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router';
import { api } from '../api';
import { formatRelative } from '../format';

// Templates of all projects (the Template item in the settings menu). Edited in each project's settings.
export function TemplatesPage() {
  const templates = useQuery({ queryKey: ['templates'], queryFn: () => api.get<TemplateListItemDto[]>('/templates') });

  return (
    <>
      <h1>Templates</h1>
      <p className="muted">Each template belongs to a project. Open one to edit it in the project settings.</p>
      {templates.isPending && <p className="muted">Loading…</p>}
      {templates.error && <p className="error">{templates.error.message}</p>}
      {templates.data && !templates.data.length && (
        <p className="muted">No templates yet. Add them on the Templates tab of a project’s settings.</p>
      )}
      {templates.data && templates.data.length > 0 && (
        <div className="table-card">
          <table>
            <thead>
              <tr>
                <th>Template</th>
                <th>Project</th>
                <th>Updated</th>
              </tr>
            </thead>
            <tbody>
              {templates.data.map((t) => (
                <tr key={t.id}>
                  <td>
                    <Link to={`/spaces/${t.spaceSlug}/edit?tab=templates&template=${t.id}`}>{t.name}</Link>
                  </td>
                  <td>{t.spaceName}</td>
                  <td className="muted" title={new Date(t.updatedAt).toLocaleString('en-US')}>
                    {formatRelative(t.updatedAt)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}
