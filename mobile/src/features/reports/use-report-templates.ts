import * as React from 'react';
import { trpc } from '~/lib/api';

/**
 * Rapportskabeloner, som en planlagt rapport altid hører til.
 *
 * Serveren opretter først sine to standardskabeloner, når en klient beder om
 * det. Web gør det på rapportsiden, så en konto, der kun bruger appen, ville
 * ellers have en tom liste og ikke kunne planlægge noget.
 */
export function useReportTemplates() {
  const { data, isLoading, isError, error, refetch } = trpc.reportTemplates.list.useQuery();
  const seed = trpc.reportTemplates.ensureSeeded.useMutation({
    onSuccess: async () => {
      await refetch();
    },
  });
  const { mutate } = seed;
  const triedRef = React.useRef(false);
  const empty = data?.length === 0;

  React.useEffect(() => {
    if (!empty || triedRef.current)
      return;
    triedRef.current = true;
    mutate();
  }, [empty, mutate]);

  return {
    templates: data ?? [],
    isLoading: isLoading || (empty && (seed.isIdle || seed.isPending)),
    isError: isError || (empty && seed.isError),
    error: error ?? seed.error,
    retry: () => {
      if (empty)
        mutate();
      else
        void refetch();
    },
  };
}
