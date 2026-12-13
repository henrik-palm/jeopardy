import { useEffect, useState } from 'react';
import { SPEAKER_TEST_MEDIA_ID, type MediaPlaybackStatus } from '@shared/mediaControls';
import { SOCKET_EVENTS } from '@shared/socketEvents';
import { socket } from '../../socket';

import ClueMedia from './ClueMedia';

// Only the projected board produces sound. The host uses the same command and
// status relay as clue media, so the test checks the speakers used during play.
export default function LobbySpeakerTest({ roomCode }: { roomCode?: string }) {
  const [status, setStatus] = useState<MediaPlaybackStatus | null>(null);

  useEffect(() => {
    if (!roomCode) return;
    function update(next: MediaPlaybackStatus) {
      if (next.mediaId === SPEAKER_TEST_MEDIA_ID) setStatus(next);
    }
    function requestStatus() {
      socket.emit(SOCKET_EVENTS.HOST_MEDIA_COMMAND, { roomCode, mediaId: SPEAKER_TEST_MEDIA_ID, action: 'status' });
    }
    socket.on(SOCKET_EVENTS.BOARD_MEDIA_STATUS, update);
    socket.on('connect', requestStatus);
    requestStatus();
    return () => {
      socket.off(SOCKET_EVENTS.BOARD_MEDIA_STATUS, update);
      socket.off('connect', requestStatus);
    };
  }, [roomCode]);

  if (!roomCode) return (
    <ClueMedia mediaType="audio" mediaUrl="/audio/speaker-test-da.mp3" audioLabel="Speaker test recording"
      controlId={SPEAKER_TEST_MEDIA_ID} paused={false} hideVideo={false} restartOnPlay />
  );

  function play() {
    socket.emit(SOCKET_EVENTS.HOST_MEDIA_COMMAND, { roomCode, mediaId: SPEAKER_TEST_MEDIA_ID, action: 'play' });
  }

  return <section aria-label="Lobby speaker test" className="rounded-xl border border-gray-700 bg-gray-900 p-4 space-y-3">
    <h2 className="text-xl font-bold text-jeopardy-gold">Speaker test</h2>
    <div className="flex flex-wrap gap-2">
      <button className="btn-primary text-sm" onClick={play}>{status?.playing ? 'Replay speaker test' : 'Test speakers'}</button>
    </div>
    {status?.error && <p role="status" className="text-sm text-amber-300">
      {status.error.startsWith('Press play') ? 'Press Play audio on the board to start the speaker test.' : status.error}
    </p>}
  </section>;
}
