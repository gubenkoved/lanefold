import { useEffect, useMemo, useState } from 'react';

/** Whether the panel matches a media query, for a layout that CSS alone cannot change. */
export function useViewport(query: string) {
  const media = useMemo(() => matchMedia(query), [query]);
  const [matches, setMatches] = useState(media.matches);
  useEffect(() => {
    const update = () => setMatches(media.matches);
    update();
    media.addEventListener('change', update);
    return () => media.removeEventListener('change', update);
  }, [media]);
  return matches;
}
