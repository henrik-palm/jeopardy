import React, { act } from 'react';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { JSDOM } from 'jsdom';
import { createRoot } from 'react-dom/client';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import Editor from '../src/pages/Editor';

test('board owners can change sharing and delete the board with confirmation', async t => {
  const dom = new JSDOM('<div id="root"></div>');
  const old = { window: globalThis.window, document: globalThis.document };
  Object.assign(globalThis, { window: dom.window, document: dom.window.document, IS_REACT_ACT_ENVIRONMENT: true });
  const board = {
    id: 'board-1', name: 'Game Night', isOwner: true, canShare: true,
    rounds: [{ id: 'round-1', pointValues: [200], categories: [] }],
  };
  let confirmed = false;
  let succeeds = false;
  let sharingFails = false;
  const sharingRequests: { shared: boolean }[] = [];
  let deletes = 0;
  Object.assign(dom.window.HTMLDialogElement.prototype, {
    showModal(this: HTMLDialogElement) { this.open = true; },
    close(this: HTMLDialogElement) {
      this.open = false;
      this.dispatchEvent(new dom.window.Event('close'));
    },
  });
  t.mock.method(dom.window, 'confirm', (message: string) => {
    assert.match(message, /Game Night/);
    assert.match(message, /cannot be undone/);
    return confirmed;
  });
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    if (options?.method === 'PATCH') {
      assert.equal(url, '/api/boards/board-1/sharing');
      const request = JSON.parse(options.body as string);
      sharingRequests.push(request);
      return sharingFails ? new Response(null, { status: 500 }) : Response.json(request);
    }
    assert.equal(url, '/api/boards/board-1');
    if (options?.method === 'DELETE') {
      deletes++;
      return new Response(null, { status: succeeds ? 204 : 500 });
    }
    return new Response(JSON.stringify(board));
  });
  const root = createRoot(document.getElementById('root')!);
  const button = (label: string) => [...document.querySelectorAll('button')].find(b => b.textContent?.trim() === label)!;
  const deleteButton = () => button('Delete board');
  try {
    await act(async () => root.render(
      <MemoryRouter initialEntries={['/editor/board-1']}>
        <Routes>
          <Route path="/editor/:boardId" element={<Editor />} />
          <Route path="/" element={<p>Dashboard</p>} />
        </Routes>
      </MemoryRouter>
    ));
    const actions = document.querySelector<HTMLElement>('summary[aria-label="Board actions"]')!;
    const dialog = document.querySelector('dialog')!;
    const [privateAccess, sharedAccess] = dialog.querySelectorAll<HTMLInputElement>('input[type="radio"]');
    const visibility = () => document.querySelector('input[aria-label="Board name"] + p')?.textContent;
    const notice = () => document.querySelector('[role="status"]')?.textContent;
    async function openAccess() {
      await act(async () => actions.click());
      assert.equal(actions.closest('details')?.open, true);
      await act(async () => button('Manage access').click());
      assert.equal(dialog.open, true);
      assert.equal(actions.closest('details')?.open, false);
    }

    assert.equal(visibility(), 'Private');
    await openAccess();
    assert.equal(privateAccess.checked, true);
    assert.equal(button('Save access').disabled, true);
    await act(async () => sharedAccess.click());
    assert.equal(sharedAccess.checked, true);
    assert.equal(visibility(), 'Private');
    await act(async () => button('Cancel').click());
    assert.equal(dialog.open, false);
    assert.deepEqual(sharingRequests, []);
    await openAccess();
    assert.equal(privateAccess.checked, true);
    await act(async () => sharedAccess.click());
    sharingFails = true;
    await act(async () => button('Save access').click());
    assert.equal(dialog.open, true);
    assert.equal(visibility(), 'Private');
    assert.equal(sharedAccess.checked, true);
    assert.match(dialog.querySelector('[role="alert"]')?.textContent ?? '', /Could not change board sharing/);
    sharingFails = false;
    await act(async () => button('Save access').click());
    assert.equal(dialog.open, false);
    assert.equal(visibility(), 'Shared with hosts');
    assert.equal(notice(), 'Board shared with hosts');
    await openAccess();
    assert.equal(sharedAccess.checked, true);
    await act(async () => privateAccess.click());
    await act(async () => button('Save access').click());
    assert.equal(visibility(), 'Private');
    assert.equal(notice(), 'Board is now private');
    assert.deepEqual(sharingRequests, [{ shared: true }, { shared: true }, { shared: false }]);
    await act(async () => deleteButton().click());
    assert.equal(deletes, 0);
    confirmed = true;
    await act(async () => deleteButton().click());
    assert.equal(deletes, 1);
    assert.match(document.querySelector('[role="alert"]')?.textContent ?? '', /Could not delete/);
    assert.equal(deleteButton().disabled, false);
    succeeds = true;
    await act(async () => deleteButton().click());
    assert.equal(deletes, 2);
    assert.equal(document.getElementById('root')?.textContent, 'Dashboard');
  } finally {
    await act(async () => root.unmount());
    dom.window.close();
    Object.assign(globalThis, old);
  }
});
