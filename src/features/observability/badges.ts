import type { BadgeTone } from '../../ui';
import type { RecordingStatus } from '../../api/types';

export function statusTone(status: RecordingStatus | undefined): BadgeTone {
  switch (status) {
    case 'finalized':
      return 'pass';
    case 'recording':
      return 'info';
    case 'truncated':
      return 'warn';
    case 'failed':
      return 'fail';
    case undefined:
      return 'neutral';
  }
}

export function wormTone(mode: string | undefined): BadgeTone {
  switch (mode) {
    case 'compliance':
      return 'accent';
    case 'governance':
      return 'neutral';
    default:
      return 'neutral';
  }
}

export function outcomeTone(outcome: string | undefined): BadgeTone {
  const o = (outcome ?? '').toLowerCase();
  if (
    o.includes('deny') ||
    o.includes('fail') ||
    o.includes('error') ||
    o.includes('reject')
  )
    return 'fail';
  if (
    o.includes('allow') ||
    o.includes('success') ||
    o.includes('ok') ||
    o.includes('grant')
  )
    return 'pass';
  if (o.includes('warn') || o.includes('pending')) return 'warn';
  return 'neutral';
}
