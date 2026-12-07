import type { MeDto } from '@specforge/shared';
import { useQuery } from '@tanstack/react-query';
import { api, RequestError } from './api';

export const ME_KEY = ['me'];

// null: the user is not logged in.
export function useMe() {
  return useQuery({
    queryKey: ME_KEY,
    queryFn: async () => {
      try {
        return await api.get<MeDto>('/me');
      } catch (err) {
        if (err instanceof RequestError && err.status === 401) return null;
        throw err;
      }
    },
    staleTime: Infinity,
  });
}
