import { supabase } from './supabaseClient';

export interface AppDataStoreChange {
  eventType: string;
  key: unknown;
  data: unknown;
}

export function subscribeToAppDataStores(
  userId: string,
  onChange: (change: AppDataStoreChange) => void,
  onStatus: (status: string, error?: unknown) => void
): (() => void) | null {
  const client = supabase;
  if (!client) return null;

  const channel = client
    .channel(`app-data-stores-${userId}`)
    .on('postgres_changes', {
      event: '*',
      schema: 'public',
      table: 'app_data_stores'
    }, payload => {
      const row = payload.eventType === 'DELETE' ? payload.old : payload.new;
      onChange({
        eventType: payload.eventType,
        key: row.key,
        data: row.data
      });
    })
    .subscribe(onStatus);

  return () => {
    void client.removeChannel(channel);
  };
}
