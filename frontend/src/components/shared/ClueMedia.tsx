import type { MediaCommand } from '@shared/mediaControls';
import { useContext, useEffect, useRef, useState } from 'react';
import type { Question } from '@shared/types';
import { getYouTubeEmbedUrl } from '../../utils/media';
import BoardAudio from '../../utils/BoardAudio';
import LoadingImage from './LoadingImage';
import { BoardMediaPlayers, silentMediaSource } from './BoardMediaPlayers';

type Props = Pick<Question, 'mediaType' | 'mediaUrl'> & {
  controlId?: string;
  paused: boolean;
  hideVideo: boolean;
  onEnded?: () => void;
  onPlaybackProblem?: (message: string) => void;
  audioLabel?: string;
  hideAudioPlayer?: boolean;
  onPlaying?: () => void;
  restartOnPlay?: boolean;
  useAnswerVideo?: boolean;
};

// Keep players mounted during an answer so reopening the buzzers resumes
// the clue from where it paused rather than replaying it from the start.
export default function ClueMedia({ mediaType, mediaUrl, paused: gamePaused, hideVideo, controlId, onEnded, onPlaybackProblem, audioLabel = 'Clue audio', hideAudioPlayer = true, onPlaying, restartOnPlay = false, useAnswerVideo = false }: Props) {
  const [manuallyPaused, setManuallyPaused] = useState(restartOnPlay);
  const [audioMode, setAudioMode] = useState<'native' | 'buffered' | 'fallback'>('native');
  const [playbackProblem, setPlaybackProblem] = useState<string>();
  const playbackProblemRef = useRef<string>();
  const paused = gamePaused || manuallyPaused;
  const mediaRef = useRef<HTMLMediaElement | null>(null);
  const players = useContext(BoardMediaPlayers);
  // Narration and its paused clue song can both be mounted.
  const audioPlayer = controlId?.endsWith(':recording') ? players?.recording : players?.audio;
  const reusedMedia = mediaType === 'audio' && controlId && audioMode !== 'buffered'
    ? audioPlayer
    : useAnswerVideo && mediaType === 'video' ? players?.video : undefined;
  const mediaParking = players?.parking;
  const mediaSlot = useRef<HTMLDivElement>(null);
  const boardAudioRef = useRef<BoardAudio | null>(null);
  const playbackCallbacks = useRef({ onPlaying, onEnded, onPlaybackProblem });
  playbackCallbacks.current = { onPlaying, onEnded, onPlaybackProblem };
  const youtubeRef = useRef<HTMLIFrameElement | null>(null);
  const youtubePlaying = useRef(false);
  const youtubeTime = useRef(0);
  const youtubeRate = useRef(1);
  const youtubeDuration = useRef<number | undefined>();
  const initiallyPaused = useRef(paused);
  const youtubePaused = useRef(paused);
  youtubePaused.current = paused;

  function getMedia() {
    return boardAudioRef.current ?? mediaRef.current;
  }

  function reportPlayback() {
    if (!controlId) return;
    const media = mediaRef.current?.getAttribute('src') === silentMediaSource ? null : getMedia();
    window.dispatchEvent(new window.CustomEvent('board-media-status', { detail: {
      mediaId: controlId,
      playing: media ? !media.paused && !media.ended : youtubePlaying.current,
      currentTime: media ? media.currentTime : youtubeTime.current,
      duration: Number.isFinite(media ? media.duration : youtubeDuration.current) ? (media ? media.duration : youtubeDuration.current) : undefined,
      playbackRate: media ? media.playbackRate : youtubeRate.current,
      error: playbackProblemRef.current,
    } }));
  }

  function reportProblem(message?: string) {
    playbackProblemRef.current = message;
    setPlaybackProblem(message);
    if (message) playbackCallbacks.current.onPlaybackProblem?.(message);
    reportPlayback();
  }

  function playbackStarted() {
    if (mediaRef.current?.getAttribute('src') === silentMediaSource) return;
    reportProblem();
    playbackCallbacks.current.onPlaying?.();
  }

  async function playMedia(media: HTMLMediaElement | BoardAudio, cancelled: () => boolean) {
    try {
      if (reusedMedia === media && mediaUrl && reusedMedia.getAttribute('src') !== mediaUrl) reusedMedia.src = mediaUrl;
      await media.play();
      if (cancelled() && (youtubePaused.current || getMedia() !== media) &&
          (media !== reusedMedia || mediaSlot.current?.contains(reusedMedia))) media.pause();
    } catch (error) {
      const errorName = (error as DOMException)?.name;
      if (cancelled() || getMedia() !== media || errorName === 'AbortError') return;
      if (media === boardAudioRef.current) {
        setAudioMode('fallback');
      } else if (controlId && audioMode === 'native' && mediaType === 'audio' &&
        typeof AudioContext === 'function' && errorName === 'NotAllowedError') {
        setAudioMode('buffered');
      } else if (mediaType === 'video') {
        reportProblem(errorName === 'NotAllowedError' ? 'Press play on the board to start the video.' : 'The video could not be played.');
      } else {
        reportProblem('Press play on the board to start the audio.');
      }
    }
  }

  useEffect(() => {
    if (audioMode !== 'buffered' || !mediaUrl) return;
    const audio = new BoardAudio(mediaUrl);
    boardAudioRef.current = audio;
    audio.addEventListener('playing', playbackStarted);
    audio.addEventListener('ended', () => playbackCallbacks.current.onEnded?.());
    return () => {
      boardAudioRef.current = null;
      audio.dispose();
    };
  }, [audioMode, mediaUrl]);

  useEffect(() => {
    const slot = mediaSlot.current;
    if (!reusedMedia || !slot || !mediaUrl) return;

    function mediaEnded() {
      if (reusedMedia?.getAttribute('src') === mediaUrl) playbackCallbacks.current.onEnded?.();
    }
    function mediaFailed() {
      if (reusedMedia?.getAttribute('src') !== mediaUrl) return;
      reportProblem(mediaType === 'video' ? 'The video could not be played.' : 'The recording could not be played.');
    }
    slot.appendChild(reusedMedia);
    mediaRef.current = reusedMedia;
    if (mediaType === 'audio') {
      reusedMedia.controls = !hideAudioPlayer;
      reusedMedia.hidden = hideAudioPlayer;
      reusedMedia.setAttribute('aria-label', audioLabel);
    }
    reusedMedia.className = mediaType === 'video'
      ? 'w-full max-h-[60dvh] object-contain rounded'
      : 'mb-6 w-full max-w-2xl';
    reusedMedia.addEventListener('playing', playbackStarted);
    reusedMedia.addEventListener('ended', mediaEnded);
    reusedMedia.addEventListener('error', mediaFailed);
    // In the lobby the speaker test starts only on command. Leave its player
    // empty so the first board interaction can prime it with the silent track.
    if (!restartOnPlay) reusedMedia.src = mediaUrl;
    return () => {
      reusedMedia.removeEventListener('playing', playbackStarted);
      reusedMedia.removeEventListener('ended', mediaEnded);
      reusedMedia.removeEventListener('error', mediaFailed);
      mediaRef.current = null;
      reusedMedia.pause();
      reusedMedia.removeAttribute('src');
      reusedMedia.load();
      mediaParking?.current?.appendChild(reusedMedia);
    };
  }, [audioLabel, controlId, hideAudioPlayer, mediaParking, mediaType, mediaUrl, restartOnPlay, reusedMedia]);

  useEffect(() => {
    if (reusedMedia) return;
    const media = mediaRef.current;
    return () => media?.pause();
  }, [mediaType, mediaUrl, audioMode, reusedMedia]);

  function sendYouTubeCommand(func: string, args: unknown[] = []) {
    youtubeRef.current?.contentWindow?.postMessage(JSON.stringify({ event: 'command', func, args }), 'https://www.youtube.com');
  }

  function syncYouTube() {
    sendYouTubeCommand(youtubePaused.current ? 'pauseVideo' : 'playVideo');
  }

  function playFromBoard() {
    const media = getMedia();
    if (!media || gamePaused) return;
    setManuallyPaused(false);
    void playMedia(media, () => false);
  }

  useEffect(() => {
    const media = getMedia();
    let cancelled = false;
    if (media) {
      if (paused) media.pause();
      else void playMedia(media, () => cancelled);
    }
    syncYouTube();
    return () => { cancelled = true; };
  }, [paused, mediaType, mediaUrl, audioMode, reusedMedia]);

  // YouTube commands can arrive before the embedded player is ready. Listen
  // for its ready message as well as sending the command when props change.
  useEffect(() => {
    if (mediaType !== 'youtube') return;
    // The frame can finish loading before its player accepts commands. Keep
    // requesting the ready handshake until the player responds.
    const readyTimer = window.setInterval(() => {
      youtubeRef.current?.contentWindow?.postMessage(JSON.stringify({ event: 'listening' }), 'https://www.youtube.com');
    }, 250);
    function onMessage(event: MessageEvent) {
      if (event.origin !== 'https://www.youtube.com' || event.source !== youtubeRef.current?.contentWindow) return;
      try {
        const message = typeof event.data === 'string' ? JSON.parse(event.data) : event.data;
        if (message.event === 'onAutoplayBlocked' && !youtubePaused.current) {
          reportProblem('Press play in the YouTube player on the board.');
        }
        const playerState = message.event === 'onStateChange' ? message.info : message.info?.playerState;
        if (typeof playerState === 'number') {
          youtubePlaying.current = playerState === 1;
          if (youtubePlaying.current && playbackProblemRef.current) playbackStarted();
        }
        if (typeof message.info?.currentTime === 'number') youtubeTime.current = message.info.currentTime;
        if (typeof message.info?.duration === 'number') youtubeDuration.current = message.info.duration;
        if (typeof message.info?.playbackRate === 'number') youtubeRate.current = message.info.playbackRate;
        reportPlayback();
        if (['onReady', 'initialDelivery'].includes(message.event)) {
          window.clearInterval(readyTimer);
          sendYouTubeCommand('addEventListener', ['onAutoplayBlocked']);
          syncYouTube();
        }
      } catch { /* Ignore unrelated player messages. */ }
    }
    window.addEventListener('message', onMessage);
    return () => {
      window.clearInterval(readyTimer);
      window.removeEventListener('message', onMessage);
    };
  }, [mediaType, mediaUrl, controlId]);

  useEffect(() => {
    if (!controlId) return;
    function command(event: Event) {
      const { mediaId, action, value } = (event as CustomEvent<MediaCommand>).detail;
      if (mediaId !== controlId) return;
      const media = getMedia();
      if (action === 'status') {
        reportPlayback();
      } else if (action === 'pause') {
        setManuallyPaused(true);
        media?.pause();
        if (media && restartOnPlay) media.currentTime = 0;
        sendYouTubeCommand('pauseVideo');
        reportPlayback();
      } else if (action === 'play') {
        if (!gamePaused) {
          setManuallyPaused(false);
          if (media && restartOnPlay) media.currentTime = 0;
          if (media && (!restartOnPlay || !manuallyPaused)) void playMedia(media, () => false);
          sendYouTubeCommand('playVideo');
        }
      } else if ((action === 'seek' || action === 'seekTo') && typeof value === 'number' && Number.isFinite(value)) {
        const currentTime = media ? media.currentTime : youtubeTime.current;
        const duration = media ? media.duration : youtubeDuration.current;
        const target = Math.max(0, Math.min(action === 'seekTo' ? value : currentTime + value, duration && Number.isFinite(duration) ? duration : Infinity));
        if (media) media.currentTime = target;
        else {
          youtubeTime.current = target;
          sendYouTubeCommand('seekTo', [target, true]);
        }
      }
    }
    window.addEventListener('board-media-command', command);
    return () => window.removeEventListener('board-media-command', command);
  }, [controlId, gamePaused, manuallyPaused, mediaType, mediaUrl, audioMode, restartOnPlay, reusedMedia]);

  useEffect(() => {
    const media = getMedia();
    if (!media || !controlId) return;
    const events = ['playing', 'pause', 'ended', 'loadedmetadata', 'error', 'seeked', 'ratechange', 'timeupdate'];
    for (const event of events) media.addEventListener(event, reportPlayback);
    reportPlayback();
    return () => { for (const event of events) media.removeEventListener(event, reportPlayback); };
  }, [controlId, mediaType, mediaUrl, audioMode, reusedMedia]);

  useEffect(() => {
    if (!controlId || !['audio', 'video', 'youtube'].includes(mediaType ?? '')) return;
    const timer = window.setInterval(reportPlayback, 500);
    return () => window.clearInterval(timer);
  }, [controlId, mediaType, mediaUrl]);

  if (!mediaUrl) return null;
  if (mediaType === 'image') {
    return <LoadingImage src={mediaUrl} alt="clue" className="max-h-[60dvh] mb-6 rounded w-full" />;
  }
  const playNeeded = playbackProblem?.startsWith('Press play');
  const notice = !gamePaused && !hideVideo && !onPlaybackProblem && playbackProblem && (
    <div className="mb-2 text-center">
      <p role="status" className="text-sm text-yellow-300">{playbackProblem}</p>
      {playNeeded && mediaType !== 'youtube' && (
        <button type="button" className="btn-ghost mt-2" onClick={playFromBoard}>{mediaType === 'video' ? 'Play video' : 'Play audio'}</button>
      )}
    </div>
  );
  if (mediaType === 'audio') {
    if (audioMode === 'buffered') return null;
    if (reusedMedia) return <>{notice}<div ref={mediaSlot} hidden={hideAudioPlayer} /></>;
    return <>{notice}<audio ref={element => { mediaRef.current = element; }} src={mediaUrl} autoPlay={!paused} controls={!hideAudioPlayer} hidden={hideAudioPlayer} aria-label={audioLabel}
      onPlaying={playbackStarted} onEnded={onEnded} onError={() => reportProblem('The recording could not be played.')}
      className="mb-6 w-full max-w-2xl" /></>;
  }
  if (mediaType === 'video') {
    if (reusedMedia) return <>{notice}<div ref={mediaSlot} className="board-answer-video-slot" /></>;
    return <>{notice}<video ref={element => { mediaRef.current = element; }} src={mediaUrl} autoPlay={!paused} playsInline controls={!controlId}
      onPlaying={playbackStarted} onError={() => reportProblem('The video could not be played.')}
      style={{ visibility: hideVideo ? 'hidden' : 'visible' }} aria-hidden={hideVideo} aria-label="Clue video" className="max-h-[60dvh] object-contain mb-6 rounded w-full" /></>;
  }
  if (mediaType === 'youtube') {
    const embed = getYouTubeEmbedUrl(mediaUrl);
    if (!embed) return null;
    const src = new URL(embed);
    src.searchParams.set('enablejsapi', '1');
    src.searchParams.set('autoplay', initiallyPaused.current ? '0' : '1');
    return (
      <>{notice}<div style={{ visibility: hideVideo ? 'hidden' : 'visible' }} aria-hidden={hideVideo} className="mb-6 w-full aspect-video max-h-[60dvh]">
        <iframe ref={youtubeRef} title="Clue video" className="w-full h-full rounded"
          src={src.toString()} allow="autoplay; fullscreen" allowFullScreen
          onLoad={() => {
            youtubeRef.current?.contentWindow?.postMessage(JSON.stringify({ event: 'listening' }), 'https://www.youtube.com');
            sendYouTubeCommand('addEventListener', ['onAutoplayBlocked']);
            syncYouTube();
          }} />
      </div></>
    );
  }
  return null;
}
