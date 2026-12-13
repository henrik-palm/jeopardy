import { createContext, type RefObject } from 'react';

export const BoardAnswerVideo = createContext<{
  video: HTMLVideoElement;
  parking: RefObject<HTMLDivElement>;
} | null>(null);

// A short, silent PCM track lets the board's first tap start an unmuted
// media element before any answer has been revealed.
export const silentVideoSource = 'data:audio/wav;base64,UklGRnQAAABXQVZFZm10IBAAAAABAAEAQB8AAEAfAAABAAgAZGF0YVAAAACAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgA==';
