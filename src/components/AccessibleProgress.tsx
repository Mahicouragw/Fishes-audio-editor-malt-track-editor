/**
 * Screen-reader-friendly progress indicator.
 * Renders smooth visual progress without spamming TalkBack/screen readers on every frame:
 * - Visual percentage text uses `aria-live="off"`.
 * - `aria-valuenow` updates only at meaningful 25% milestones (0, 25, 50, 75, 100).
 */
export function AccessibleProgress({ progress, message }: { progress: number; message: string }) {
  const pct = Math.max(0, Math.min(100, Math.round((Number.isFinite(progress) ? progress : 0) * 100)));
  const milestone = Math.floor(pct / 25) * 25;

  return (
    <div
      className="progress"
      role="progressbar"
      aria-valuenow={milestone}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-label={message || 'Processing'}
    >
      <div className="progress-bar" style={{ width: `${pct}%` }} aria-hidden="true" />
      <span aria-live="off">{message} {pct}%</span>
    </div>
  );
}
