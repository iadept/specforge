import {
  type ChangesetDetailDto,
  type ChangesetDto,
  CLOSED_CHANGESET_STATUSES,
  type DocDto,
  nodeFile,
  resolveDocLink,
  type SearchHitDto,
  type SpaceDto,
  type TemplateDto,
  type TreeNodeDto,
} from '@specforge/shared';
import { keepPreviousData, type QueryClient, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate, useParams } from 'react-router';
import { api } from './api';

// Which tree is open: the project's main or a feature draft.
export type DocRef = { spaceId: string; featureId?: string };

export function useDocRef(): DocRef {
  const { id, featureId } = useParams<{ id: string; featureId?: string }>();
  return { spaceId: id!, featureId };
}

// The tree's address in the API and in the UI.
export const apiBase = ({ spaceId, featureId }: DocRef) =>
  featureId ? `/spaces/${spaceId}/changesets/${featureId}` : `/spaces/${spaceId}`;
export const uiBase = ({ spaceId, featureId }: DocRef) =>
  featureId ? `/spaces/${spaceId}/features/${featureId}` : `/spaces/${spaceId}`;
export const docUrl = (ref: DocRef, nodeId: string) => `${uiBase(ref)}/docs/${nodeId}`;

const refKey = (ref: DocRef) => ['space', ref.spaceId, ref.featureId ?? 'main'];
export const treeKey = (ref: DocRef) => [...refKey(ref), 'tree'];
export const docKey = (ref: DocRef, nodeId: string) => [...refKey(ref), 'node', nodeId];
export const featuresKey = (spaceId: string) => ['space', spaceId, 'features'];
export const featureKey = (spaceId: string, featureId: string) => [...featuresKey(spaceId), featureId];

// After a tree change: the tree itself, and in a feature also its change counter.
export function invalidateTree(queryClient: QueryClient, ref: DocRef) {
  queryClient.invalidateQueries({ queryKey: treeKey(ref) });
  if (ref.featureId) queryClient.invalidateQueries({ queryKey: featuresKey(ref.spaceId) });
}

// After a move or rename: the server fixes links in other documents, so cached documents are stale.
export function invalidateDocs(queryClient: QueryClient, ref: DocRef) {
  queryClient.invalidateQueries({ queryKey: [...refKey(ref), 'node'] });
}

export function useSpace(id: string) {
  return useQuery({ queryKey: ['space', id], queryFn: () => api.get<SpaceDto>(`/spaces/${id}`) });
}

// Project templates: edited in project settings, inserted from the editor.
export const templatesKey = (spaceId: string) => ['space', spaceId, 'templates'];
export function useTemplates(spaceId: string) {
  return useQuery({ queryKey: templatesKey(spaceId), queryFn: () => api.get<TemplateDto[]>(`/spaces/${spaceId}/templates`) });
}

export function useDoc(ref: DocRef, nodeId: string) {
  return useQuery({ queryKey: docKey(ref, nodeId), queryFn: () => api.get<DocDto>(`${apiBase(ref)}/nodes/${nodeId}`) });
}

// While the project is synced with git in the background, the state is polled until the sync ends.
export const SYNC_POLL_MS = 1000;

export function useFeatures(spaceId: string) {
  return useQuery({
    queryKey: featuresKey(spaceId),
    queryFn: () => api.get<ChangesetDto[]>(`/spaces/${spaceId}/changesets`),
  });
}

export function useFeature(spaceId: string, featureId: string | undefined) {
  return useQuery({
    queryKey: featureKey(spaceId, featureId ?? ''),
    queryFn: () => api.get<ChangesetDetailDto>(`/spaces/${spaceId}/changesets/${featureId}`),
    enabled: Boolean(featureId),
  });
}

// A new feature from the current main; after creation its draft opens.
export function useCreateFeature(spaceId: string, onCreated?: () => void) {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  return useMutation({
    mutationFn: (title: string) => api.post<ChangesetDto>(`/spaces/${spaceId}/changesets`, { title }),
    onSuccess: (feature) => {
      queryClient.invalidateQueries({ queryKey: featuresKey(spaceId) });
      onCreated?.();
      navigate(uiBase({ spaceId, featureId: feature.id }));
    },
  });
}

export const isOpenFeature = (f: ChangesetDto) => !CLOSED_CHANGESET_STATUSES.includes(f.status);

// A system admin passes any check, as on the server.
// No roles: any user edits main, and a feature while it's open.
export function useCanEdit(ref: DocRef) {
  const feature = useFeature(ref.spaceId, ref.featureId);
  if (!ref.featureId) return true;
  return Boolean(feature.data && isOpenFeature(feature.data));
}

export const filePath = nodeFile;

export function useTree(ref: DocRef) {
  return useQuery({ queryKey: treeKey(ref), queryFn: () => api.get<TreeNodeDto[]>(`${apiBase(ref)}/tree`) });
}

// Full-text search over document names and text; the caller debounces the query.
export function useSearch(ref: DocRef, query: string) {
  return useQuery({
    queryKey: [...refKey(ref), 'search', query],
    queryFn: () => api.get<SearchHitDto[]>(`${apiBase(ref)}/search?q=${encodeURIComponent(query)}`),
    enabled: query.length > 0,
    placeholderData: keepPreviousData,
  });
}

// Link from document fromFile → page address in Specforge.
// undefined: not a link to a document (external, anchor, image); null: no such document.
export function useDocLinks(ref: DocRef, fromFile: string) {
  const tree = useTree(ref);
  return (href: string): string | null | undefined => {
    const link = resolveDocLink(fromFile, href);
    if (!link) return undefined;
    // While the tree loads, don't mark the link as broken.
    if (!tree.data) return undefined;
    const node = tree.data.find((n) => nodeFile(n) === link.file);
    return node ? `${docUrl(ref, node.id)}${link.hash}` : null;
  };
}
