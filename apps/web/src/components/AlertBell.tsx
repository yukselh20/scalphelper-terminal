import { useStore, type StoreApi } from 'zustand';
import type { AlertsState } from '../stores/alertsStore';

/** The top bar's alert state: missed alerts, whether sound works yet, and the mute toggle. */
export function AlertBell({ store, onOpen }: { store: StoreApi<AlertsState>; onOpen?(): void }) {
  const missed = useStore(store, (s) => s.missed);
  const unlocked = useStore(store, (s) => s.soundUnlocked);
  const muted = useStore(store, (s) => s.muted);
  return (
    <span className="alert-bell">
      <button type="button" className={missed > 0 ? 'menu-button alert-bell-button missed' : 'menu-button alert-bell-button'} aria-label={missed > 0 ? `Alerts, ${missed} missed` : 'Alerts'} onClick={() => onOpen?.()}>
        🔔{missed > 0 && <span className="alert-missed">{missed} missed</span>}
      </button>
      {!unlocked && !muted && <span className="alert-sound-off">sound off · click anywhere</span>}
      <button type="button" className="menu-button alert-mute" aria-label={muted ? 'Unmute alert sound' : 'Mute alert sound'} aria-pressed={muted} onClick={() => store.getState().setMuted(!muted)}>
        {muted ? '🔇' : '🔊'}
      </button>
    </span>
  );
}
