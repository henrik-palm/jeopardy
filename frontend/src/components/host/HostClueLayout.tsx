import { Fragment, useLayoutEffect, useRef, type ReactNode } from 'react';
import { useMobileHost } from '../../hooks/useMobileHost';

export default function HostClueLayout({ actions, children, keepInView }: {
  actions: ReactNode;
  children: ReactNode;
  keepInView: string;
}) {
  const mobile = useMobileHost();
  const content = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    if (mobile && content.current?.getClientRects().length) {
      content.current.focus({ preventScroll: true });
    }
  }, [mobile]);

  useLayoutEffect(() => {
    if (mobile && content.current) content.current.scrollTop = 0;
  }, [keepInView, mobile]);

  const readingArea = <div key="content" ref={content} className="host-clue-body" tabIndex={mobile ? -1 : undefined}>{children}</div>;
  const actionArea = <Fragment key="actions">{actions}</Fragment>;
  return <section className="host-clue" aria-label="Question actions">
    {mobile ? [readingArea, actionArea] : [actionArea, readingArea]}
  </section>;
}
