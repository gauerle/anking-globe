import { useState, useEffect, useCallback, useRef } from 'react';
import { fetchCards, cleanCards } from '../utils/api';
import { readCache, writeCache } from '../utils/cache';

export function useCards() {
  // A saved copy shows the team at once; the fresh one replaces it when it arrives
  const [cards, setCards] = useState(() => readCache('cards', cleanCards) || []);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const shown = useRef(cards.length > 0);

  const loadCards = useCallback(async () => {
    try {
      setLoading(true);
      const data = await fetchCards();
      setCards(data);
      writeCache('cards', data);
      shown.current = data.length > 0;
      setError(null);
    } catch (err) {
      console.error('Failed to load cards:', err);
      // With a saved copy on screen, a failed refresh leaves it there
      if (!shown.current) setError(err.message);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadCards();
  }, [loadCards]);

  // Only an empty screen counts as loading; a refresh behind the saved copy is quiet
  return { cards, loading: loading && cards.length === 0, error, refetch: loadCards };
}
