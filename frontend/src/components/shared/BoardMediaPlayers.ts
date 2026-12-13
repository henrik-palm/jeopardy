import { createContext, type RefObject } from 'react';

export const BoardMediaPlayers = createContext<{
  video: HTMLVideoElement;
  audio: HTMLAudioElement;
  recording: HTMLAudioElement;
  parking: RefObject<HTMLDivElement>;
} | null>(null);

// A short, silent PCM track lets the board's first tap start an unmuted
// media element before a clip is requested.
export const silentMediaSource = 'data:audio/wav;base64,UklGRnQAAABXQVZFZm10IBAAAAABAAEAQB8AAEAfAAABAAgAZGF0YVAAAACAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgA==';
