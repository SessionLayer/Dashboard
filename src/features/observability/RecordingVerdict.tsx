import { Badge } from '../../ui';
import type { Verdict } from './verdict';

export function RecordingVerdict({ verdict }: { verdict: Verdict }) {
  return (
    <div
      className={`recording-verdict recording-verdict-${verdict.tone}`}
      role={verdict.tone === 'fail' ? 'alert' : 'status'}
    >
      <p className="recording-verdict-badges">
        {verdict.badges.map((b) => (
          <Badge key={b} tone={verdict.tone}>
            {b}
          </Badge>
        ))}
      </p>
      <p className="recording-verdict-headline">{verdict.headline}</p>
      {verdict.detail.map((d) => (
        <p key={d} className="muted">
          {d}
        </p>
      ))}
    </div>
  );
}
