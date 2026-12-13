import React, { act } from 'react';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createRoot } from 'react-dom/client';
import { JSDOM } from 'jsdom';
import ClueMedia from '../src/components/shared/ClueMedia';
import FinalClueMedia from '../src/components/final/FinalClueMedia';
import ResponseMedia from '../src/components/shared/ResponseMedia';
import { enableSounds } from '../src/utils/sounds';
import type { FinalPublicState } from '../../backend/src/shared/types';

for (const mediaType of ['audio', 'video', 'youtube'] as const) {
  test(`${mediaType} clue starts, pauses on buzz, and resumes without replacing its player`, async () => {
    const dom = new JSDOM('<div id="root"></div>', { url: 'http://localhost' });
    const old = { window: globalThis.window, document: globalThis.document };
    Object.assign(globalThis, { window: dom.window, document: dom.window.document, IS_REACT_ACT_ENVIRONMENT: true });
    let plays = 0;
    let pauses = 0;
    dom.window.HTMLMediaElement.prototype.play = async () => { plays++; };
    dom.window.HTMLMediaElement.prototype.pause = () => { pauses++; };
    const root = createRoot(document.getElementById('root')!);
    const mediaUrl = mediaType === 'youtube' ? 'https://youtu.be/dQw4w9WgXcQ' : `/clue.${mediaType}`;
    const render = (paused: boolean) => act(async () => root.render(
      <ClueMedia mediaType={mediaType} mediaUrl={mediaUrl} paused={paused} hideVideo={paused} />,
    ));
    try {
      await render(false);
      const player = document.querySelector<HTMLMediaElement | HTMLIFrameElement>('audio,video,iframe')!;
      const commands: string[] = [];
      if (mediaType === 'youtube') {
        const iframe = player as HTMLIFrameElement;
        assert.match(iframe.src, /autoplay=1/);
        assert.match(iframe.src, /enablejsapi=1/);
        iframe.contentWindow!.postMessage = (message: string) => { commands.push(JSON.parse(message).func); };
      } else {
        assert.equal(plays, 1);
        assert.equal((player as HTMLMediaElement).autoplay, true);
        (player as HTMLMediaElement).currentTime = 12;
      }
      await render(true);
      assert.equal(document.querySelector('audio,video,iframe'), player);
      if (mediaType === 'youtube') {
        assert.equal(commands.at(-1), 'pauseVideo');
        assert.equal(player.parentElement!.style.visibility, 'hidden');
        // A late player-ready event must respect the buzz that already arrived.
        window.dispatchEvent(new dom.window.MessageEvent('message', {
          origin: 'https://www.youtube.com', source: (player as HTMLIFrameElement).contentWindow,
          data: JSON.stringify({ event: 'onReady' }),
        }));
        assert.equal(commands.at(-1), 'pauseVideo');
      } else {
        assert.equal(pauses, 1);
        assert.equal((player as HTMLMediaElement).currentTime, 12);
        if (mediaType === 'video') assert.equal(player.style.visibility, 'hidden');
      }
      await render(false);
      assert.equal(document.querySelector('audio,video,iframe'), player);
      if (mediaType === 'youtube') {
        assert.equal(commands.at(-1), 'playVideo');
        assert.equal(player.parentElement!.style.visibility, 'visible');
      } else {
        assert.equal(plays, 2);
        assert.equal((player as HTMLMediaElement).currentTime, 12);
        if (mediaType === 'video') assert.equal(player.style.visibility, 'visible');
      }
    } finally {
      await act(async () => root.unmount());
      dom.window.close();
      Object.assign(globalThis, old);
    }
  });
}

test('remote clue audio falls back to the unlocked board audio context when native autoplay is denied', async () => {
  const dom = new JSDOM('<div id="root"></div>', { url: 'http://localhost' });
  const old = { window: globalThis.window, document: globalThis.document, fetch: globalThis.fetch, AudioContext: globalThis.AudioContext };
  class Source {
    onended: (() => void) | null = null;
    offset = 0;
    stopped = false;
    connect() {}
    disconnect() {}
    start(_when: number, offset: number) { this.offset = offset; }
    stop() { this.stopped = true; }
  }
  const sources: Source[] = [];
  class Context extends EventTarget {
    state = 'suspended';
    currentTime = 0;
    destination = {};
    createGain() { return { gain: { value: 1 }, connect() {} }; }
    createBufferSource() { const source = new Source(); sources.push(source); return source; }
    async decodeAudioData() { return { duration: 30 }; }
    async resume() { this.state = 'running'; }
  }
  const context = new Context();
  const fetchedAudio: string[] = [];
  Object.assign(globalThis, {
    window: dom.window, document: dom.window.document, IS_REACT_ACT_ENVIRONMENT: true,
    AudioContext: class { constructor() { return context; } },
    fetch: async (url: string) => {
      fetchedAudio.push(url);
      return new Response(new Uint8Array([1]));
    },
  });
  dom.window.HTMLMediaElement.prototype.play = async () => {
    throw new dom.window.DOMException('A user gesture is required', 'NotAllowedError');
  };
  dom.window.HTMLMediaElement.prototype.pause = () => {};
  const root = createRoot(document.getElementById('root')!);
  let ended = 0;
  const problems: string[] = [];
  const statuses: Array<{ playing: boolean; currentTime: number }> = [];
  window.addEventListener('board-media-status', event => statuses.push((event as CustomEvent).detail));
  const render = (paused: boolean) => act(async () => root.render(
    <ClueMedia mediaType="audio" mediaUrl="/clue.mp3" paused={paused} hideVideo={false} controlId="song:clue"
      onEnded={() => ended++} onPlaybackProblem={problem => problems.push(problem)} />,
  ));
  const send = (action: string, value?: number) => act(async () => window.dispatchEvent(new dom.window.CustomEvent(
    'board-media-command', { detail: { mediaId: 'song:clue', action, value } },
  )));
  try {
    await enableSounds();
    await render(true);
    assert.equal(sources.length, 0);
    await render(false);
    assert.equal(sources.length, 1);
    assert.equal(statuses.at(-1)?.playing, true);
    assert.deepEqual(problems, []);

    context.currentTime = 4;
    await send('pause');
    assert.equal(sources[0].stopped, true);
    assert.equal(statuses.at(-1)?.currentTime, 4);
    assert.equal(ended, 0);
    await send('seek', 3);
    await send('play');
    assert.equal(sources.length, 2);
    assert.equal(sources[1].offset, 7);
    assert.deepEqual(fetchedAudio, ['/clue.mp3']);

    const finished = sources[1].onended!;
    await act(async () => finished());
    assert.equal(statuses.at(-1)?.playing, false);
    assert.equal(ended, 1);
    await send('play');
    assert.equal(sources.at(-1)?.offset, 0);
    const replay = sources.at(-1)!;
    const recordingsEnded: string[] = [];
    const finalClue = { stage: 'clue', clueRecordingId: 'recording-1', clueAudioUrl: '/recording.mp3' } as FinalPublicState;
    await act(async () => root.render(
      <FinalClueMedia finalJeopardy={finalClue} onRecordingEnded={id => recordingsEnded.push(id)} />,
    ));
    assert.equal(replay.stopped, true);
    assert.equal(ended, 1);
    assert.deepEqual(fetchedAudio, ['/clue.mp3', '/recording.mp3']);
    assert.equal(statuses.at(-1)?.playing, true);
    const recordingFinished = sources.at(-1)!.onended!;
    await act(async () => recordingFinished());
    assert.deepEqual(recordingsEnded, ['recording-1']);

    await act(async () => root.render(<FinalClueMedia finalJeopardy={{
      ...finalClue, clueRecordingId: null, mediaType: 'audio', mediaUrl: '/final-clue.mp3',
    }} />));
    assert.equal(statuses.at(-1)?.playing, true);

    await act(async () => root.render(<ResponseMedia responseMediaType="audio" responseMediaUrl="/answer.mp3"
      autoPlay controlId="final:response" />));
    assert.deepEqual(fetchedAudio, ['/clue.mp3', '/recording.mp3', '/final-clue.mp3', '/answer.mp3']);
    assert.equal(statuses.at(-1)?.playing, true);
  } finally {
    await act(async () => root.unmount());
    dom.window.close();
    Object.assign(globalThis, old);
  }
});

for (const mediaType of ['audio', 'video', 'youtube'] as const) {
  test(`remote ${mediaType} controls target the board player and respect answer pauses`, async () => {
    const dom = new JSDOM('<div id="root"></div>', { url: 'http://localhost' });
    const old = { window: globalThis.window, document: globalThis.document };
    Object.assign(globalThis, { window: dom.window, document: dom.window.document, IS_REACT_ACT_ENVIRONMENT: true });
    let plays = 0;
    let pauses = 0;
    dom.window.HTMLMediaElement.prototype.play = async () => { plays++; };
    dom.window.HTMLMediaElement.prototype.pause = () => { pauses++; };
    const root = createRoot(document.getElementById('root')!);
    const render = (paused = false) => act(async () => root.render(<ClueMedia controlId="q:clue" mediaType={mediaType}
      mediaUrl={mediaType === 'youtube' ? 'https://youtu.be/dQw4w9WgXcQ' : '/media'} paused={paused} hideVideo={paused} />));
    const commands: Array<{ func: string; args: unknown[] }> = [];
    async function send(action: string, value?: number, mediaId = 'q:clue') {
      await act(async () => window.dispatchEvent(new dom.window.CustomEvent('board-media-command', { detail: { mediaId, action, value } })));
    }
    try {
      await render();
      const media = document.querySelector<HTMLMediaElement>('audio,video');
      const frame = document.querySelector('iframe');
      if (frame) frame.contentWindow!.postMessage = (message: string) => { commands.push(JSON.parse(message)); };
      const statuses: Array<{ mediaId: string; playing: boolean }> = [];
      window.addEventListener('board-media-status', event => statuses.push((event as CustomEvent).detail));
      if (media) {
        Object.defineProperty(media, 'paused', { value: false, configurable: true });
        media.dispatchEvent(new dom.window.Event('playing'));
      } else {
        window.dispatchEvent(new dom.window.MessageEvent('message', {
          origin: 'https://www.youtube.com', source: frame!.contentWindow,
          data: JSON.stringify({ event: 'infoDelivery', info: { playerState: 1 } }),
        }));
      }
      assert.equal(statuses.at(-1)?.mediaId, 'q:clue');
      assert.equal(statuses.at(-1)?.playing, true);
      if (media) {
        Object.defineProperty(media, 'paused', { value: true, configurable: true });
        media.dispatchEvent(new dom.window.Event('ended'));
      } else {
        window.dispatchEvent(new dom.window.MessageEvent('message', {
          origin: 'https://www.youtube.com', source: frame!.contentWindow,
          data: JSON.stringify({ event: 'onStateChange', info: 0 }),
        }));
      }
      assert.equal(statuses.at(-1)?.mediaId, 'q:clue');
      assert.equal(statuses.at(-1)?.playing, false);
      await send('status');
      assert.equal(statuses.at(-1)?.mediaId, 'q:clue');
      assert.equal(statuses.at(-1)?.playing, false);
      const initialPlays = plays;
      await send('pause', undefined, 'other:clue');
      assert.equal(pauses, 0);
      assert.equal(commands.length, 0);
      await send('pause');
      assert.ok(media ? pauses > 0 : commands.at(-1)?.func === 'pauseVideo');
      // A buzz and reopen must not override the host's manual pause.
      await render(true);
      await render(false);
      assert.equal(plays, initialPlays);
      await send('play');
      assert.ok(media ? plays > initialPlays : commands.at(-1)?.func === 'playVideo');
      if (media) {
        media.currentTime = 12;
        Object.defineProperty(media, 'duration', { value: 25 });
      } else {
        window.dispatchEvent(new dom.window.MessageEvent('message', {
          origin: 'https://www.youtube.com', source: frame!.contentWindow,
          data: JSON.stringify({ event: 'infoDelivery', info: { currentTime: 12, duration: 25 } }),
        }));
      }
      await send('seekTo', 12);
      assert.ok(media ? media.currentTime === 12 : commands.at(-1)?.args[0] === 12);
      await send('seek', -10);
      assert.ok(media ? media.currentTime === 2 : commands.at(-1)?.func === 'seekTo' && commands.at(-1)?.args[0] === 2);
      await send('seek', -10);
      assert.ok(media ? media.currentTime === 0 : commands.at(-1)?.args[0] === 0);
      await send('seek', 10);
      assert.ok(media ? media.currentTime === 10 : commands.at(-1)?.args[0] === 10);
      await send('seek', 60);
      assert.ok(media ? media.currentTime === 25 : commands.at(-1)?.args[0] === 25);
      await render(true);
      const beforePlay = plays;
      const beforeCommands = commands.length;
      await send('play');
      assert.equal(plays, beforePlay);
      assert.equal(commands.length, beforeCommands);
      await act(async () => root.unmount());
      const beforeUnmountCommand = commands.length;
      await send('play');
      assert.equal(commands.length, beforeUnmountCommand);
    } finally {
      await act(async () => root.unmount());
      dom.window.close();
      Object.assign(globalThis, old);
    }
  });
}

for (const mediaType of ['video', 'youtube'] as const) {
  test(`blocked ${mediaType} autoplay reports how to start playback and clears when playback begins`, async () => {
    const dom = new JSDOM('<div id="root"></div>', { url: 'http://localhost' });
    const old = { window: globalThis.window, document: globalThis.document };
    Object.assign(globalThis, { window: dom.window, document: dom.window.document, IS_REACT_ACT_ENVIRONMENT: true });
    const root = createRoot(document.getElementById('root')!);
    const statuses: Array<{ error?: string }> = [];
    window.addEventListener('board-media-status', event => statuses.push((event as CustomEvent).detail));
    let blocked = true;
    dom.window.HTMLMediaElement.prototype.play = async function () {
      if (blocked) throw new dom.window.DOMException('Blocked', 'NotAllowedError');
      this.dispatchEvent(new dom.window.Event('playing'));
    };
    dom.window.HTMLMediaElement.prototype.pause = () => {};
    try {
      await act(async () => root.render(<ClueMedia mediaType={mediaType}
        mediaUrl={mediaType === 'video' ? '/clip.mp4' : 'https://youtu.be/dQw4w9WgXcQ'}
        controlId="q:clue" paused={false} hideVideo={false} />));
      if (mediaType === 'youtube') {
        const frame = document.querySelector('iframe')!;
        const commands: Array<{ func: string; args: unknown[] }> = [];
        frame.contentWindow!.postMessage = (message: string) => commands.push(JSON.parse(message));
        const send = (data: object) => act(async () => window.dispatchEvent(new dom.window.MessageEvent('message', {
          origin: 'https://www.youtube.com', source: frame.contentWindow, data: JSON.stringify(data),
        })));
        await send({ event: 'onReady' });
        assert.ok(commands.some(command => command.func === 'addEventListener' && command.args[0] === 'onAutoplayBlocked'));
        await send({ event: 'onAutoplayBlocked' });
        assert.match(document.querySelector('[role=status]')!.textContent!, /YouTube player on the board/);
        assert.match(statuses.at(-1)?.error ?? '', /YouTube player on the board/);
        await send({ event: 'onStateChange', info: 1 });
      } else {
        assert.equal(document.querySelector('video')!.controls, false);
        assert.match(statuses.at(-1)?.error ?? '', /start the video/);
        blocked = false;
        const play = document.querySelector('button')!;
        assert.equal(play.textContent, 'Play video');
        await act(async () => play.click());
      }
      assert.equal(document.querySelector('[role=status]'), null);
      assert.equal(statuses.at(-1)?.error, undefined);
    } finally {
      await act(async () => root.unmount());
      dom.window.close();
      Object.assign(globalThis, old);
    }
  });
}
