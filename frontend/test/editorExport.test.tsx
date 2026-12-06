import React, { act } from 'react';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { JSDOM } from 'jsdom';
import { createRoot } from 'react-dom/client';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import Dashboard from '../src/pages/Dashboard';
import Editor from '../src/pages/Editor';

test('a board backup can be downloaded from the editor after opening it from the dashboard', async t => {
  const dom = new JSDOM('<div id="root"></div>');
  const old = { window: globalThis.window, document: globalThis.document };
  Object.assign(globalThis, { window: dom.window, document: dom.window.document, IS_REACT_ACT_ENVIRONMENT: true });

  const board = {
    id: 'board-1', name: 'Spilaften 🎉', isOwner: false, shared: true, roundCount: 1, updatedAt: '2026-01-01',
    rounds: [{ id: 'round-1', pointValues: [200], categories: [] }],
  };
  let downloadName: string | undefined;
  t.mock.method(dom.window.HTMLAnchorElement.prototype, 'click', function (this: HTMLAnchorElement) {
    assert.match(this.href, /^blob:/);
    downloadName = this.download;
  });
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    if (url === '/api/host-auth') return Response.json({ user: { name: 'Host' }, games: [] });
    if (url === '/api/boards') return Response.json([board]);
    if (url === '/api/boards/board-1') return Response.json(board);
    assert.equal(url, '/api/boards/board-1/backup');
    assert.equal(options?.method, undefined);
    return new Response('backup', {
      headers: { 'Content-Disposition': "attachment; filename*=UTF-8''Spilaften%20%F0%9F%8E%89.zip" },
    });
  });

  const root = createRoot(document.getElementById('root')!);
  const findButton = (label: string) => [...document.querySelectorAll('button')]
    .find(button => button.textContent === label);
  try {
    await act(async () => root.render(
      <MemoryRouter>
        <Routes>
          <Route path="/" element={<Dashboard />} />
          <Route path="/editor/:boardId" element={<Editor />} />
        </Routes>
      </MemoryRouter>
    ));
    assert.equal(findButton('↓ Export'), undefined);
    assert.ok(findButton('Import'));
    assert.match(document.getElementById('root')?.textContent ?? '', /Game Night Host Dashboard/);
    assert.doesNotMatch(document.getElementById('root')?.textContent ?? '', /Signed in as/);
    assert.equal(document.querySelector('section h2')?.textContent, 'Shared boards');
    await act(async () => findButton('✏ Edit')!.click());
    assert.equal(document.querySelector('[aria-controls="board-sharing"]'), null);
    await act(async () => findButton('↓ Export')!.click());
    assert.equal(downloadName, 'Spilaften 🎉.zip');
  } finally {
    await act(async () => root.unmount());
    dom.window.close();
    Object.assign(globalThis, old);
  }
});
