/** Converts an approved YouTube URL into a canonical embed URL. */
export function getYouTubeEmbedUrl(value: string): string | undefined {
  let url: URL;
  try { url = new URL(value); } catch { return undefined; }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return undefined;
  const [route, segment] = url.pathname.split('/').slice(1);
  let id: string | null = null;
  if (url.hostname === 'youtu.be') id = route;
  else if (['www.youtube.com', 'youtube.com', 'm.youtube.com', 'www.youtube-nocookie.com'].includes(url.hostname)) {
    if (route === 'watch') id = url.searchParams.get('v');
    else if (route === 'embed' || route === 'shorts' || route === 'live') id = segment;
  }
  return id && /^[A-Za-z0-9_-]{11}$/.test(id) ? `https://www.youtube.com/embed/${id}?autoplay=1` : undefined;
}
