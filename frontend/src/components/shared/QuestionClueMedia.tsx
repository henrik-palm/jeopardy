import { useState } from 'react';
import type { GameState, Question } from '@shared/types';
import { SOCKET_EVENTS } from '@shared/socketEvents';
import { socket } from '../../socket';
import ClueMedia from './ClueMedia';

// Narration and gated audio are tracked by the server so refreshes cannot
// replay completed audio or let stale playback open buzzers/start a DD timer.
export default function QuestionClueMedia({ question, gameState, roomCode }: {
  question: Question; gameState: GameState; roomCode: string;
}) {
  const [problem, setProblem] = useState('');
  const reading = !!question.clueAudioUrl && !gameState.responseVisible && !!gameState.clueRecordingId;
  const gatedAudio = question.openBuzzersAfterAudio && question.mediaType === 'audio' && !!question.mediaUrl;
  const waitingForAudio = gatedAudio && !gameState.responseVisible && !!gameState.clueAudioPlaybackId;
  const activeMediaId = `${question.id}:${reading ? 'recording' : 'clue'}`;
  const showMedia = !gameState.responseVisible || !question.responseMediaUrl ||
    !['audio', 'video', 'youtube'].includes(question.responseMediaType ?? '') || question.mediaType === 'image';
  const showAudioProblem = reading || (showMedia && question.mediaType === 'audio' && (!gatedAudio || waitingForAudio));

  return <>
    {reading && <div className="mb-4 w-full max-w-2xl text-center">
      <ClueMedia key={gameState.clueRecordingId ?? question.id} mediaType="audio" mediaUrl={question.clueAudioUrl}
        controlId={`${question.id}:recording`} audioLabel="Clue recording" paused={false} hideVideo={false} hideAudioPlayer
        useBoardAudioWhenBlocked
        onPlaybackProblem={setProblem}
        onPlaying={() => setProblem('')}
        onEnded={() => {
          if (gameState.clueRecordingId) socket.emit(SOCKET_EVENTS.HOST_CLUE_RECORDING_ENDED, {
            roomCode, questionId: question.id, recordingId: gameState.clueRecordingId,
          });
        }} />
    </div>}
    {showMedia && <ClueMedia controlId={`${question.id}:clue`} key={`${question.id}:${question.mediaUrl}`} {...question}
      paused={reading || (!!gatedAudio && !waitingForAudio) || (!gameState.responseVisible && !!gameState.buzzedPlayerId)}
      onPlaying={() => setProblem('')}
      onPlaybackProblem={question.mediaType === 'audio' ? setProblem : undefined}
      useBoardAudioWhenBlocked
      onEnded={() => {
        if (waitingForAudio && !reading && gameState.clueAudioPlaybackId) socket.emit(SOCKET_EVENTS.HOST_CLUE_AUDIO_ENDED, {
          roomCode, questionId: question.id, playbackId: gameState.clueAudioPlaybackId,
        });
      }}
      hideVideo={!!gameState.buzzedPlayerId && !gameState.responseVisible} />}
    {showAudioProblem && problem && <p role="alert" className="text-sm text-yellow-300">{problem}</p>}
    {showAudioProblem && problem.startsWith('Press play') && <button className="btn-ghost mt-2" onClick={() => {
      window.dispatchEvent(new CustomEvent('board-media-command', { detail: { mediaId: activeMediaId, action: 'play' } }));
    }}>{reading ? 'Play recording' : 'Play clip'}</button>}
  </>;
}
