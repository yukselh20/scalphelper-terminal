/** A panel whose content arrives in a later milestone. */
export function PlaceholderPanel({ text }: { text: string }) {
  return <div className="placeholder-panel muted">{text}</div>;
}
