import { useState } from 'react';

export default function ShareLink({ label, url, open = false, wrap = false, shareLabel, compactOpenLabel }: {
  label: string;
  url: string;
  open?: boolean;
  wrap?: boolean;
  shareLabel?: string;
  compactOpenLabel?: string;
}) {
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState(false);
  async function copy() {
    try {
      // Clipboard API is unavailable on plain HTTP LAN origins.
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(url);
      } else {
        const input = document.createElement('textarea');
        input.value = url;
        input.style.position = 'fixed';
        input.style.opacity = '0';
        document.body.appendChild(input);
        const focused = document.activeElement;
        try {
          input.select();
          if (!document.execCommand('copy')) throw new Error('Copy failed');
        } finally {
          input.remove();
          if (focused instanceof HTMLElement) focused.focus();
        }
      }
      setError(false);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      setError(true);
    }
  }
  async function share() {
    if (!navigator.share) return copy();
    try {
      await navigator.share({ title: label, url });
    } catch (error) {
      if (!(error instanceof DOMException) || error.name !== 'AbortError') await copy();
    }
  }
  if (shareLabel) {
    return <div className="grid gap-2">
      <button type="button" className="btn-ghost text-sm" aria-label={shareLabel} onClick={share}>
        {copied ? 'Copied' : shareLabel}
      </button>
      {copied && <span role="status" className="sr-only">Link copied</span>}
      {error && <p role="status" className="text-sm text-yellow-300">
        Select and copy the join link. <span className="block select-all break-all font-mono text-slate-200">{url}</span>
      </p>}
    </div>;
  }
  const copyButton = (
    <button type="button" className="text-xs btn-ghost py-1 px-2 flex-shrink-0" aria-label={`Copy ${label.toLowerCase()}`} onClick={copy}>
      {copied ? 'Copied' : 'Copy'}
    </button>
  );
  if (compactOpenLabel) {
    return <div className="grid grid-cols-[minmax(0,1fr)_auto] gap-2">
      <a className="host-touch-link btn-ghost inline-flex items-center justify-center text-sm" href={url} target="_blank" rel="noopener noreferrer">{compactOpenLabel}</a>
      {copyButton}
      {copied && <span role="status" className="sr-only">Link copied</span>}
      {error && <p role="status" className="col-span-full text-sm text-yellow-300">
        Select and copy the URL. <span className="block select-all break-all font-mono text-slate-200">{url}</span>
      </p>}
    </div>;
  }
  return (
    <div className="bg-gray-800 rounded p-2 flex items-center gap-2">
      <div className="flex-1 min-w-0">
        <div className="text-xs text-gray-400">{label}</div>
        <div className={`${wrap || error ? 'break-all select-all' : 'truncate'} text-xs text-gray-300 font-mono`}>{url}</div>
        {copied && <span role="status" className="sr-only">Link copied</span>}
        {error && <p role="status" className="text-sm text-yellow-300">Select and copy the URL above.</p>}
      </div>
      {open && <a href={url} target="_blank" rel="noopener noreferrer" title="Open in a new tab" className="host-touch-link text-xs btn-ghost py-1 px-2 flex-shrink-0">Open</a>}
      {copyButton}
    </div>
  );
}
