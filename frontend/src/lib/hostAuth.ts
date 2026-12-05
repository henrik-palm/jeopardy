const STORAGE_KEY = 'jeopardy:hostPasscode';

export function getStoredPasscode(): string | null {
  try { return localStorage.getItem(STORAGE_KEY); } catch { return null; }
}

function setStoredPasscode(value: string) {
  try { localStorage.setItem(STORAGE_KEY, value); } catch { /* ignore */ }
}

function clearStoredPasscode() {
  try { localStorage.removeItem(STORAGE_KEY); } catch { /* ignore */ }
}

function promptForPasscode(): string | null {
  const value = window.prompt('Enter the host passcode:');
  if (value) setStoredPasscode(value);
  return value;
}

// Wraps protected host requests (board reads/writes and uploads): attaches the
// stored passcode header, and only prompts on a 401 from a protected server.
// Local servers without a passcode must not require a browser prompt.
export async function hostFetch(input: string, init: RequestInit = {}): Promise<Response> {
  const passcode = getStoredPasscode();

  const headers = new Headers(init.headers);
  if (passcode) headers.set('X-Host-Passcode', passcode);

  let res = await fetch(input, { ...init, headers });

  if (res.status === 401) {
    const failure = await res.clone().json().catch(() => null);
    if (failure?.authMode === 'sso') return res;
    clearStoredPasscode();
    const retry = promptForPasscode();
    if (retry) {
      headers.set('X-Host-Passcode', retry);
      res = await fetch(input, { ...init, headers });
    }
  }

  return res;
}
