import React, { act } from 'react';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build } from 'esbuild';
import { JSDOM } from 'jsdom';
import { Resvg } from '@resvg/resvg-js';
import { PNG } from 'pngjs';
import jsQR from 'jsqr';
import * as gm from '../../backend/src/socket/gameManager';
import { SOCKET_EVENTS as E } from '../../backend/src/shared/socketEvents';

test('board lobby, host readiness and phones follow the explicit start transition and reconnect state', async () => {
  const testDir = dirname(fileURLToPath(import.meta.url));
  const tempDir = await mkdtemp(join(testDir, '.lobby-'));
  const dom = new JSDOM('<div id="root"></div>', { url: 'http://192.168.1.5:5173' });
  const originalFetch = globalThis.fetch;
  dom.window.HTMLMediaElement.prototype.pause = () => {};
  dom.window.HTMLMediaElement.prototype.load = () => {};
  const primedPlayers = new WeakSet<HTMLMediaElement>();
  const plays = new Map<string, HTMLMediaElement[]>();
  dom.window.HTMLMediaElement.prototype.play = async function () {
    const source = this.getAttribute('src');
    if (source?.startsWith('data:audio/wav')) primedPlayers.add(this);
    if (source && ['/answer.mp4', '/song.m4a', '/narration.mp3', '/audio/speaker-test-da.mp3'].includes(source)) {
      if (!primedPlayers.has(this)) throw new dom.window.DOMException('A user gesture is required', 'NotAllowedError');
      plays.set(source, [...(plays.get(source) ?? []), this]);
    }
  };
  Object.assign(globalThis, { window: dom.window, document: dom.window.document,
    localStorage: dom.window.localStorage, HTMLElement: dom.window.HTMLElement, CustomEvent: dom.window.CustomEvent,
    IS_REACT_ACT_ENVIRONMENT: true, requestAnimationFrame: () => 1, cancelAnimationFrame: () => {},
  });
  const { createRoot } = await import('react-dom/client');
  const { MemoryRouter, Route, Routes } = await import('react-router-dom');
  const state = gm.createSession('board');
  const room = state.roomCode;
  const board = { id: 'board', name: 'Lobby test', rounds: [{ id: 'round', pointValues: [200], categories: [{ id: 'cat', name: 'Test category', questions: [{ id: 'clue', value: 200, clue: 'Clue', response: 'Answer', mediaType: 'audio', mediaUrl: '/song.m4a', clueAudioUrl: '/narration.mp3', responseMediaType: 'video', responseMediaUrl: '/answer.mp4' }] }] }], finalJeopardy: { category: 'Final', clue: 'Clue', response: 'Answer' } };
  globalThis.fetch = async () => new Response(JSON.stringify(board));
  const handlers = new Map<string, (...args: any[]) => void>();
  const emitted: string[] = [];
  const socket = {
    connected: false,
    on: (event: string, handler: (...args: any[]) => void) => handlers.set(event, handler),
    off: (event: string) => handlers.delete(event),
    emit: (event: string, payload?: any, ack?: (res: any) => void) => {
      emitted.push(event);
      if (event === E.HOST_LOBBY_BUZZER) {
        const ok = gm.setLobbyBuzzer(room, payload.action);
        ack?.({ ok });
        handlers.get(E.GAME_STATE)?.(structuredClone(state));
      } else if (event === E.HOST_ASSIGN_TEAM || event === E.HOST_SET_MODE) {
        const result = event === E.HOST_ASSIGN_TEAM
          ? gm.assignTeam(room, payload.playerId, payload.teamId)
          : gm.setMode(room, payload.mode);
        ack?.(result);
        handlers.get(E.GAME_STATE)?.(structuredClone(state));
      }
    },
    timeout: () => ({ emit: (event: string, _payload: unknown, ack: (...args: any[]) => void) => {
      emitted.push(event);
      if (event === E.HOST_SET_JOIN_BASE_URL) {
        assert.equal(gm.setPlayerJoinBaseUrl(room, (_payload as any).baseUrl), true);
      } else assert.equal(gm.startGame(room), true);
      ack(null, { ok: true });
      handlers.get(E.GAME_STATE)?.(structuredClone(state));
    } }),
  };
  (globalThis as any).__lobbySocket = socket;
  const intro = { plays: 0, stops: 0 };
  (globalThis as any).__lobbyIntro = intro;
  const root = createRoot(document.getElementById('root')!);
  try {
    await build({
      stdin: { contents: `export { default as BoardView } from './pages/BoardView'; export { default as Host } from './pages/Host'; export { default as Buzzer } from './pages/Buzzer';`, resolveDir: join(testDir, '../src'), loader: 'tsx' },
      outfile: join(tempDir, 'lobby.mjs'), bundle: true, platform: 'node', format: 'esm', packages: 'external', jsx: 'automatic', tsconfig: join(testDir, '../tsconfig.json'),
      plugins: [{ name: 'socket', setup(builder) {
        builder.onResolve({ filter: /\/utils\/sounds$/ }, () => ({ path: 'sounds', namespace: 'test-sounds' }));
        builder.onLoad({ filter: /.*/, namespace: 'test-sounds' }, () => ({
          contents: ['enableSounds', 'playDailyDouble', 'playBuzzerReady', 'playBuzzIn', 'playWrong', 'playFinalJeopardy', 'playTick', 'playTimesUp', 'playReveal', 'playWinnerFanfare', 'playThinkingPulse', 'stopThinkingPulse']
            .map(name => `export function ${name}() {}`).join('\n') + `
              export const preloadGameIntro = async () => {};
              export function playGameIntro() {
                globalThis.__lobbyIntro.plays++;
                return () => { globalThis.__lobbyIntro.stops++; };
              }`, loader: 'js',
        }));
        builder.onResolve({ filter: /\/socket$/ }, () => ({ path: 'socket', namespace: 'test' }));
        builder.onLoad({ filter: /.*/, namespace: 'test' }, () => ({ contents: 'export const socket = globalThis.__lobbySocket;', loader: 'js' }));
      } }],
    });
    const { BoardView, Host, Buzzer } = await import(pathToFileURL(join(tempDir, 'lobby.mjs')).href);
    async function mount(path: string, pattern: string, element: React.ReactNode) {
      await act(async () => root.render(null));
      await act(async () => root.render(<MemoryRouter initialEntries={[path]}><Routes><Route path={pattern} element={element} /></Routes></MemoryRouter>));
    }
    async function broadcast() { await act(async () => handlers.get(E.GAME_STATE)!(structuredClone(state))); }
    const fullscreenButton = () => document.querySelector<HTMLButtonElement>('button[aria-label="Fullscreen"]');
    await mount(`/board/${room}`, '/board/:roomCode', <BoardView />);
    await broadcast();
    assert.match(document.body.textContent!, /Scan to join—players will appear here/);
    assert.equal(fullscreenButton(), null);
    assert.doesNotMatch(document.body.textContent!, /Test category/);
    assert.match(document.body.textContent!, /Team mode/);
    gm.setMode(room, 'individual');
    const svg = document.querySelector('svg')!;
    svg.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
    const png = PNG.sync.read(new Resvg(svg.outerHTML).render().asPng());
    assert.equal(jsQR(new Uint8ClampedArray(png.data), png.width, png.height)?.data, `http://192.168.1.5:5173/buzz/${room}`);
    const alice = gm.addPlayer(room, 'Alice', '#ffffff')!;
    await broadcast();
    assert.match(document.body.textContent!, /1 player joined/);
    assert.match(document.body.textContent!, /Individual mode/);
    gm.setMode(room, 'teams');
    gm.saveTeam(room, undefined, 'Blue', '#0000ff');
    gm.assignTeam(room, alice.id, state.teams[0].id);
    const bob = gm.addPlayer(room, 'Bob', '#ffffff')!;
    await broadcast();
    assert.match(document.body.textContent!, /Team mode/);
    assert.match(document.body.textContent!, /Blue.*Alice.*Captain/);
    assert.match(document.body.textContent!, /Awaiting team assignment.*Bob/);
    gm.setLobbyBuzzer(room, 'open');
    await broadcast();
    assert.ok(document.querySelector('.board-buzzer-dock--lobby .buzzer-status--display.buzzer-status--open'));
    gm.recordBuzz(room, bob.id, bob.name, Date.now());
    await broadcast();
    assert.match(document.querySelector('.board-buzzer-dock--lobby .buzzer-status--display')!.textContent!, /Buzzed in.*Bob/);
    assert.ok(document.querySelector('.board-buzzer-dock--lobby [aria-label="Answer countdown"]'));
    assert.equal(document.querySelector('.board-buzz-order'), null);
    gm.finishBuzzCollection(room, state.buzzWindow);
    await broadcast();
    assert.match(document.querySelector('.board-buzzer-dock--lobby .board-buzz-order')!.textContent!, /Bob.*First/);
    assert.ok(document.querySelector('[aria-label="Join game"]'), 'practice keeps the join QR visible');
    gm.setLobbyBuzzer(room, 'reset');
    await broadcast();
    assert.equal(document.querySelector('.board-buzzer-dock--lobby'), null);
    assert.equal(document.querySelector('[aria-label="Answer countdown"]'), null);
    // A reconnect gets the same lobby and roster.
    await act(async () => handlers.get('connect')!());
    assert.equal(emitted.at(-1), E.HOST_JOIN);
    socket.connected = true;
    await mount('/host/board', '/host/:boardId', <Host />);
    await act(async () => handlers.get(E.HOST_CREATED)!({ roomCode: room, state: structuredClone(state) }));
    const control = (text: string) => [...document.querySelectorAll('button')].find(button => button.textContent === text)!;
    const invite = document.querySelector('[aria-labelledby="lobby-invite-title"]')!;
    const tools = document.querySelector<HTMLDetailsElement>('.host-lobby-tools')!;
    const boardLink = invite.querySelector<HTMLAnchorElement>('a[href$="/board/' + room + '"]')!;
    assert.ok(boardLink);
    let copiedUrl: string | undefined;
    document.execCommand = command => {
      assert.equal(command, 'copy');
      copiedUrl = document.querySelector<HTMLTextAreaElement>('body > textarea')?.value;
      return true;
    };
    const copyBoard = invite.querySelector<HTMLButtonElement>('[aria-label="Copy board view link"]')!;
    await act(async () => copyBoard.click());
    assert.equal(copiedUrl, boardLink.href);
    assert.equal(copyBoard.textContent, 'Copied');
    assert.ok(invite.querySelector('[aria-label="Share join link"]'));
    assert.equal(tools.open, false);
    const addPlayerName = tools.querySelector<HTMLInputElement>('#lobby-player-name')!;
    assert.ok(addPlayerName);
    assert.equal(document.querySelector('[aria-labelledby="lobby-roster-title"] form'), null);
    await act(async () => handlers.get(E.GAME_STATE)!({ ...structuredClone(state), players: [] }));
    await act(async () => control('Go to setup').click());
    assert.equal(tools.open, true);
    assert.equal(document.activeElement, addPlayerName);
    await act(async () => {
      Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, 'value')!.set!.call(addPlayerName, 'Walk-in');
      addPlayerName.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
    });
    await act(async () => control('Add player').click());
    assert.equal(emitted.at(-1), E.HOST_ADD_PLAYER);
    assert.equal(addPlayerName.value, '');
    await broadcast();
    tools.open = false;
    const rules = tools.nextElementSibling as HTMLDetailsElement;
    assert.equal(rules.querySelector('summary')?.textContent?.trim(), 'Read rules');
    assert.equal(rules.open, false);
    assert.equal(control('Play theme').disabled, false, 'theme is available without an open clue');
    assert.ok(tools.contains(control('Play theme')));
    const gameMenu = document.querySelector<HTMLDetailsElement>('.host-menu')!;
    assert.equal(gameMenu.querySelector('summary')?.textContent, 'Game menu');
    assert.equal(tools.querySelector('#player-join-base-url'), null);
    const joinBase = gameMenu.querySelector<HTMLInputElement>('#player-join-base-url')!;
    assert.ok(joinBase);
    gameMenu.open = true;
    joinBase.closest('details')!.open = true;
    await act(async () => {
      Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, 'value')!.set!.call(joinBase, '192.168.1.42:5173');
      joinBase.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
    });
    await act(async () => control('Save join URL').click());
    assert.equal(state.settings.playerJoinBaseUrl, 'http://192.168.1.42:5173');
    assert.match(document.body.textContent!, new RegExp(`http://192.168.1.42:5173/buzz/${room}`));
    const qrLink = [...document.querySelectorAll('a')].find(a => a.href.includes('/qr/'))!;
    assert.equal(new URL(qrLink.href).searchParams.get('baseUrl'), 'http://192.168.1.42:5173');
    await act(async () => control('Play theme').click());
    assert.equal(emitted.at(-1), E.HOST_MEDIA_COMMAND);
    await act(async () => control('Open buzzers').click());
    assert.equal(state.phase, 'lobby');
    assert.equal(control('Open buzzers').disabled, true);
    const practiceOpen = structuredClone(state);
    gm.recordBuzz(room, alice.id, alice.name, Date.now());
    await broadcast();
    const practiceWinner = structuredClone(state);
    assert.match(document.querySelector('[aria-label="Lobby buzzer test"]')!.textContent!, /Alice.*First/);
    assert.ok(document.querySelector('[aria-label="Lobby buzzer test"] [aria-label="Answer countdown"]'));
    await act(async () => control('Reset test').click());
    assert.equal(state.buzzerState, 'idle');
    assert.equal(document.querySelector('[aria-label="Buzz order"]'), null);
    assert.equal(document.querySelector('[aria-label="Answer countdown"]'), null);
    const start = () => [...document.querySelectorAll('button')].find(b => b.textContent === 'Start game')!;
    assert.equal(start().disabled, true);
    assert.match(document.querySelector('#lobby-readiness')!.textContent!, /Assign Bob to a team/);
    const assignment = document.querySelector<HTMLSelectElement>('[aria-label="Team for Bob"]')!;
    assert.ok(assignment.closest('.host-lobby-player')?.querySelector('[aria-label="Rename Bob"]'));
    assert.match(document.querySelector('[aria-label="Team for Alice"]')!.closest('.host-lobby-player')!.textContent!, /Captain/);
    assert.equal(document.querySelectorAll('[aria-label="Team for Bob"]').length, 1);
    await act(async () => control('Go to setup').click());
    assert.equal(document.activeElement, assignment);
    assert.doesNotMatch(document.body.textContent!, /Test category|Start Final Jeopardy|Next Round|Select a card/);
    const mode = document.querySelector('fieldset[aria-labelledby="lobby-mode-title"]')!;
    const teamsMode = mode.querySelector<HTMLInputElement>('input[value="teams"]')!;
    const individualMode = mode.querySelector<HTMLInputElement>('input[value="individual"]')!;
    assert.equal(teamsMode.checked, true);
    async function select(element: HTMLSelectElement, value: string) {
      await act(async () => {
        element.value = value;
        element.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
      });
    }
    await act(async () => individualMode.click());
    assert.equal(state.mode, 'individual');
    assert.equal(individualMode.checked, true);
    assert.equal(start().disabled, false);
    assert.equal(document.querySelector('[aria-label="Team for Bob"]'), null);
    await act(async () => teamsMode.click());
    assert.equal(state.mode, 'teams');
    const restoredAssignment = document.querySelector<HTMLSelectElement>('[aria-label="Team for Bob"]')!;
    await select(restoredAssignment, state.teams[0].id);
    assert.equal(state.players.find(player => player.id === bob.id)?.teamId, state.teams[0].id);
    const lobby = structuredClone(state);
    assert.equal(start().disabled, false);
    await act(async () => start().click());
    assert.equal(emitted.at(-1), E.HOST_START);
    assert.match(document.body.textContent!, /Test category/);
    assert.equal(document.querySelector('[aria-label="Lobby setup"]'), null);
    const liveMenu = document.querySelector<HTMLDetailsElement>('.host-menu')!;
    liveMenu.open = true;
    const playerToolsSummary = [...liveMenu.querySelectorAll('summary')].find(summary => summary.textContent === 'Player tools')!;
    const playerTools = playerToolsSummary.closest('details')!;
    assert.equal(playerTools.open, false);
    await act(async () => playerToolsSummary.click());
    assert.equal(playerTools.open, true);
    const liveToggle = playerTools.querySelector<HTMLInputElement>('input[role="switch"]')!;
    const liveToggleLabel = liveToggle.closest('label')!;
    assert.equal(liveToggleLabel.textContent?.trim(), 'Show test buzzers');
    const testBuzzer = () => document.querySelector('[aria-label="Test buzzer for Alice"]');
    assert.equal(liveToggle.checked, false);
    assert.equal(testBuzzer(), null);
    await act(async () => liveToggleLabel.click());
    assert.equal(liveToggle.checked, true);
    assert.ok(testBuzzer()?.closest('[aria-label="Game information"]'));
    await act(async () => liveToggleLabel.click());
    assert.equal(testBuzzer(), null);
    assert.equal(liveMenu.querySelector('#live-player-name'), null, 'team membership is locked during play');
    await act(async () => handlers.get(E.GAME_STATE)!({ ...structuredClone(state), mode: 'individual' }));
    const livePlayerName = playerTools.querySelector<HTMLInputElement>('#live-player-name')!;
    assert.ok(livePlayerName);
    assert.equal(document.querySelector('[aria-label="Game information"] form'), null);
    assert.equal(control('Add player').disabled, true);
    await act(async () => {
      Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, 'value')!.set!.call(livePlayerName, 'Late arrival');
      livePlayerName.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
    });
    await act(async () => control('Add player').click());
    assert.equal(emitted.at(-1), E.HOST_ADD_PLAYER);
    assert.equal(livePlayerName.value, '');
    let fullscreenElement: Element | null = null;
    function setFullscreenElement(element: Element | null) {
      fullscreenElement = element;
      document.dispatchEvent(new dom.window.Event('fullscreenchange'));
    }
    Object.defineProperties(document, {
      fullscreenEnabled: { value: true },
      fullscreenElement: { get: () => fullscreenElement },
      exitFullscreen: { value: async () => setFullscreenElement(null) },
    });
    dom.window.HTMLElement.prototype.requestFullscreen = async function () { setFullscreenElement(this); };
    await mount(`/board/${room}`, '/board/:roomCode', <BoardView />);
    await broadcast();
    assert.match(document.body.textContent!, /Test category/);
    assert.ok(document.querySelector('[aria-label="Player scores"]')?.contains(fullscreenButton()));
    assert.equal(fullscreenButton()!.textContent, '');
    assert.equal(document.querySelector('[aria-label="Join game"]'), null);
    assert.equal(intro.plays, 0, 'joining an ongoing game does not play the intro');
    await act(async () => handlers.get(E.GAME_STATE)!(lobby));
    const updatedSvg = document.querySelector('svg')!;
    updatedSvg.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
    const updatedPng = PNG.sync.read(new Resvg(updatedSvg.outerHTML).render().asPng());
    assert.equal(jsQR(new Uint8ClampedArray(updatedPng.data), updatedPng.width, updatedPng.height)?.data, `http://192.168.1.42:5173/buzz/${room}`);
    assert.match(document.body.textContent!, /Sound is not enabled/);
    assert.ok(fullscreenButton()!.parentElement?.classList.contains('bottom-2'));
    assert.ok(fullscreenButton()!.parentElement?.classList.contains('right-2'));
    await act(async () => fullscreenButton()!.click());
    const fullscreenBoard = document.fullscreenElement;
    assert.ok(fullscreenBoard?.contains(document.querySelector('[aria-label="Join game"]')));
    assert.equal(fullscreenButton(), null);
    assert.equal(control('Exit fullscreen'), undefined);
    assert.doesNotMatch(document.body.textContent!, /Sound is not enabled/);
    const primedSongPlayer = document.querySelector<HTMLAudioElement>('audio[aria-label="Speaker test recording"]')!;
    assert.ok(primedPlayers.has(primedSongPlayer));
    await act(async () => handlers.get(E.BOARD_MEDIA_COMMAND)!({ mediaId: 'lobby:speaker-test', action: 'play' }));
    assert.deepEqual(plays.get('/audio/speaker-test-da.mp3'), [primedSongPlayer]);
    await broadcast();
    assert.equal(document.fullscreenElement, fullscreenBoard);
    assert.match(fullscreenBoard.textContent!, /Test category/);
    await act(async () => window.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'q' })));
    assert.equal(document.fullscreenElement, null);
    await act(async () => fullscreenButton()!.click());
    await act(async () => setFullscreenElement(null));
    assert.ok(fullscreenButton(), 'the button returns when the browser exits fullscreen');
    assert.doesNotMatch(document.body.textContent!, /Sound is not enabled/, 'enabled sound stays enabled when the lobby becomes the game board');
    assert.equal(intro.plays, 1, 'the live lobby-to-game transition plays the intro');
    await broadcast();
    await act(async () => handlers.get('connect')!());
    await broadcast();
    assert.equal(intro.plays, 1, 'state updates and reconnects do not replay music');
    await act(async () => handlers.get(E.BOARD_MEDIA_COMMAND)!({ mediaId: 'game:theme', action: 'play' }));
    assert.equal(intro.plays, 2, 'the theme command replays the music');
    assert.equal(intro.stops, 1, 'replaying stops the previous theme');
    gm.openQuestion(room, 'clue', false);
    await broadcast();
    assert.equal(intro.stops, 2, 'selecting the first clue stops the intro');
    const primedVideo = document.querySelector<HTMLVideoElement>('video[aria-label="Correct answer video"]')!;
    assert.ok(primedPlayers.has(primedVideo), 'the lobby tap primes a video before the answer is revealed');
    const clueState = { ...structuredClone(state), clueVisible: true };
    await act(async () => handlers.get(E.GAME_STATE)!({ ...clueState, clueRecordingId: 'recording-1' }));
    const narrator = document.querySelector<HTMLAudioElement>('audio[aria-label="Clue recording"]')!;
    assert.ok(primedPlayers.has(narrator));
    assert.deepEqual(plays.get('/narration.mp3'), [narrator]);
    assert.equal(plays.has('/song.m4a'), false, 'the song waits for narration');
    const beforeRecordingEnds = emitted.length;
    await act(async () => narrator.dispatchEvent(new dom.window.Event('ended')));
    assert.ok(emitted.slice(beforeRecordingEnds).includes(E.HOST_CLUE_RECORDING_ENDED));
    await act(async () => handlers.get(E.GAME_STATE)!(clueState));
    assert.deepEqual(plays.get('/song.m4a'), [primedSongPlayer]);
    for (let reveal = 0; reveal < 2; reveal++) {
      await act(async () => handlers.get(E.GAME_STATE)!({ ...structuredClone(state), clueVisible: true, responseVisible: true }));
      assert.equal(document.querySelector('.board-answer-video-slot video'), primedVideo);
      assert.equal(primedVideo.controls, false);
      assert.equal(plays.get('/answer.mp4')?.at(-1), primedVideo);
      assert.equal(plays.get('/answer.mp4')?.length, reveal + 1);
      await broadcast();
      assert.equal(primedVideo.getAttribute('src'), null, 'closing the response unloads the clip');
    }
    await mount(`/buzz/${room}`, '/buzz/:roomCode', <Buzzer />);
    await act(async () => handlers.get(E.PLAYER_JOINED)!({ player: alice, state: lobby }));
    assert.match(document.body.textContent!, /Press early to try the lockout/);
    assert.equal(document.querySelector<HTMLButtonElement>('.player-buzz-button')!.disabled, false);
    await act(async () => handlers.get(E.GAME_STATE)!(practiceOpen));
    assert.equal(document.querySelector<HTMLButtonElement>('.player-buzz-button')!.disabled, false);
    await act(async () => document.querySelector<HTMLButtonElement>('.player-buzz-button')!.click());
    assert.equal(emitted.at(-1), E.BUZZ);
    await act(async () => handlers.get(E.GAME_STATE)!(practiceWinner));
    assert.match(document.body.textContent!, /First buzz!/);
    assert.ok(document.querySelector('.player-buzz-button [aria-label="Answer countdown"]'));
    assert.doesNotMatch(document.body.textContent!, /Your turn to answer/);
    assert.equal(document.querySelector<HTMLButtonElement>('.player-buzz-button')!.disabled, true);
    await act(async () => handlers.get(E.PLAYER_JOINED)!({ player: alice, state: practiceWinner }));
    assert.match(document.body.textContent!, /First buzz!/);
    await act(async () => handlers.get(E.GAME_STATE)!(lobby));
    assert.equal(document.querySelector('[aria-label="Buzz order"]'), null);
    await broadcast();
    assert.doesNotMatch(document.body.textContent!, /Waiting for the host to start the game/);
    gm.openQuestion(room, 'clue', false);
    gm.revealClue(room, 'image');
    await broadcast();
    assert.equal(document.querySelector<HTMLButtonElement>('.player-buzz-button')!.disabled, false);
    assert.match(document.body.textContent!, /BUZZ!/);
    // Rejoining during play restores the current buzzer state.
    await act(async () => handlers.get(E.PLAYER_JOINED)!({ player: alice, state: structuredClone(state) }));
    assert.equal(document.querySelector<HTMLButtonElement>('.player-buzz-button')!.disabled, false);
  } finally {
    await act(async () => root.unmount());
    gm.deleteSession(room);
    globalThis.fetch = originalFetch;
    dom.window.close();
    await rm(tempDir, { recursive: true, force: true });
    delete (globalThis as any).__lobbySocket;
    delete (globalThis as any).__lobbyIntro;
  }
});
