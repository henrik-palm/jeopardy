import { playerJoinUrl } from '@shared/joinUrl';
import { QRCodeSVG } from 'qrcode.react';

export default function PlayerJoinCode({ roomCode, baseUrl, compact = false }: { roomCode: string; baseUrl?: string; compact?: boolean }) {
  const playerUrl = playerJoinUrl(roomCode, baseUrl || window.location.origin);
  return <section aria-label="Join game" className={`flex min-w-0 flex-col items-center text-center ${compact ? 'gap-2' : 'gap-5'}`}>
    {!compact && <>
      <h2 className="text-3xl md:text-5xl font-black text-jeopardy-gold">Scan to join</h2>
      <p className="text-2xl">Room <strong className="tracking-widest text-jeopardy-gold">{roomCode}</strong></p>
    </>}
    <QRCodeSVG value={playerUrl} size={640} level="M" marginSize={4}
      title={`Scan to join room ${roomCode}`}
      className={`h-auto max-w-full flex-shrink-0 ${compact ? 'w-40' : 'w-[min(36vh,400px)]'}`} />
    {!compact && <p className="text-lg text-gray-300">Connect to the same Wi-Fi, then scan with your phone camera.</p>}
    <p className="text-sm md:text-base break-all text-gray-300">{playerUrl}</p>
  </section>;
}
