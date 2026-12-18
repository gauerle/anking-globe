import { useState, useEffect, useCallback } from 'react';
import { API_BASE, cleanGroups } from '../utils/api';
import { readCache, writeCache } from '../utils/cache';

export function useGroups() {
  const [groups, setGroups] = useState(() => readCache('groups', cleanGroups) || []);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);

  const fetchGroups = useCallback(async () => {
    try {
      setLoading(true);
      const res = await fetch(`${API_BASE}/groups`);
      if (!res.ok) throw new Error('Failed to fetch groups');
      const data = cleanGroups(await res.json());
      setGroups(data);
      writeCache('groups', data);
      setError(null);
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchGroups();
  }, [fetchGroups]);

  return { groups, loading: loading && groups.length === 0, error, refetch: fetchGroups };
}
