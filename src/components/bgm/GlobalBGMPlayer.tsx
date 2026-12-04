/**
 * GlobalBGMPlayer keeps the small audio engine ready for entry playback.
 * The large visual panel is imported only after the visitor opens it.
 */

import type { PlaylistGroup } from '@components/markdown/audio-player/PlayerPlaylist';
import { useAudioPlayer } from '@hooks/useAudioPlayer';
import { useBgmAutoplay } from '@hooks/useBgmAutoplay';
import { useTranslation } from '@hooks/useTranslation';
import type { BgmAudioGroup } from '@lib/config/types';
import { type MetingSong, resolvePlaylist } from '@lib/meting';
import { useStore } from '@nanostores/react';
import { useEffect, useState } from 'react';
import { $bgmPanelOpen, closeBgmPanel } from '@/store/bgm';
import { bgmWidgetEnabled } from '@/store/settings';

const loadPanel = () => import('./BgmPanel');

interface GlobalBGMPlayerProps {
  autoplay: boolean;
  localTracks: MetingSong[];
  audioGroups: BgmAudioGroup[];
  metingApi?: string;
}

export default function GlobalBGMPlayer({ autoplay, localTracks, audioGroups, metingApi }: GlobalBGMPlayerProps) {
  const { t } = useTranslation();
  const panelOpen = useStore($bgmPanelOpen);
  const widgetEnabled = useStore(bgmWidgetEnabled);
  const [Panel, setPanel] = useState<typeof import('./BgmPanel').default | null>(null);
  const [panelError, setPanelError] = useState<string | null>(null);
  const [panelRetry, setPanelRetry] = useState(0);
  const [tracks, setTracks] = useState<MetingSong[]>(localTracks);
  const [groups, setGroups] = useState<PlaylistGroup[]>([{ startIndex: 0, count: localTracks.length }]);
  const [loading, setLoading] = useState(audioGroups.length > 0);
  const [error, setError] = useState<string | null>(null);
  const [retryKey, setRetryKey] = useState(0);
  const [playlistRequested, setPlaylistRequested] = useState(autoplay && audioGroups.length > 0);

  useEffect(() => {
    if (panelOpen) setPlaylistRequested(true);
  }, [panelOpen]);

  // Retain the loaded UI after closing so its exit animation and selected tab survive.
  // Retry a failed import on reopening, or through the retry button.
  // biome-ignore lint/correctness/useExhaustiveDependencies: panelRetry explicitly retries the import.
  useEffect(() => {
    if (!panelOpen || Panel) return;
    let cancelled = false;
    setPanelError(null);
    void loadPanel().then(
      (module) => {
        if (!cancelled) setPanel(() => module.default);
      },
      (reason: unknown) => {
        if (!cancelled) setPanelError(reason instanceof Error ? reason.message : 'Failed to load player');
      },
    );
    return () => {
      cancelled = true;
    };
  }, [panelOpen, Panel, panelRetry]);

  // Local songs are available without waiting for a music platform. External playlists
  // still resolve for autoplay, or when the visitor opens the player.
  // biome-ignore lint/correctness/useExhaustiveDependencies: retryKey explicitly retries the playlist.
  useEffect(() => {
    if (!playlistRequested) {
      setTracks(localTracks);
      setGroups([{ startIndex: 0, count: localTracks.length }]);
      return;
    }
    let cancelled = false;
    setLoading(audioGroups.length > 0);
    setError(null);

    async function resolve() {
      try {
        const results = await Promise.all(audioGroups.map((group) => resolvePlaylist(group.list, metingApi)));
        if (cancelled) return;

        const allTracks: MetingSong[] = [...localTracks];
        const resolvedGroups: PlaylistGroup[] = localTracks.length ? [{ startIndex: 0, count: localTracks.length }] : [];
        for (let index = 0; index < results.length; index++) {
          const startIndex = allTracks.length;
          allTracks.push(...results[index]);
          resolvedGroups.push({ title: audioGroups[index].title, startIndex, count: results[index].length });
        }
        setTracks(allTracks);
        setGroups(resolvedGroups);
        setLoading(false);
      } catch (reason) {
        if (!cancelled) {
          setError(reason instanceof Error ? reason.message : 'Failed to load playlist');
          setLoading(false);
        }
      }
    }

    void resolve();
    return () => {
      cancelled = true;
    };
  }, [playlistRequested, localTracks, audioGroups, retryKey, metingApi]);

  const player = useAudioPlayer(tracks);
  useBgmAutoplay({
    enabled: autoplay && widgetEnabled,
    ready: player.ready,
    trackCount: tracks.length,
    playing: player.state.playing,
    error: player.state.error,
    play: player.play,
  });

  if (Panel) {
    return (
      <Panel
        tracks={tracks}
        groups={groups}
        player={player}
        loading={loading}
        error={error}
        onRetry={() => setRetryKey((key) => key + 1)}
      />
    );
  }
  if (!panelOpen || !widgetEnabled) return null;
  return (
    <section className="bgm-panel-position" id="global-bgm-panel" aria-label={t('floating.bgm')}>
      <div className="bgm-panel flex items-center justify-between gap-4 rounded-2xl p-6 shadow-xl">
        <output>{panelError ? t('audio.loadError', { error: panelError }) : t('audio.loading')}</output>
        {panelError && (
          <button type="button" onClick={() => setPanelRetry((key) => key + 1)}>
            {t('audio.retry')}
          </button>
        )}
        <button type="button" onClick={closeBgmPanel}>
          {t('audio.closePanel')}
        </button>
      </div>
    </section>
  );
}
