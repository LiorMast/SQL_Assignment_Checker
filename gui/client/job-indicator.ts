/** The top bar's slot for the running job: a spinner and its name, linked to the exercise's steps tab. Empty when nothing runs. */
import type { JobSummary } from '../events';
import { api } from './api';
import { el } from './dom';
import { onEvent } from './events';

function show(job: JobSummary | undefined): void {
  const slot = document.getElementById('job-indicator');
  if (!slot) return;
  if (!job || job.status !== 'running') {
    slot.replaceChildren();
    return;
  }
  const label = el('span', {}, job.label);
  slot.replaceChildren(
    el('span', { class: 'spinner', 'aria-hidden': 'true' }),
    job.exercise ? el('a', { href: `#/ex/${encodeURIComponent(job.exercise)}/steps` }, label) : label,
  );
}

/** Shows the job that is running now (also one started before the page opened) and follows the job events. */
export function startJobIndicator(): void {
  onEvent('job', (e) => show(e.job));
  api<{ jobs: JobSummary[] }>('GET', '/api/jobs').then(
    ({ jobs }) => show(jobs.find((j) => j.status === 'running')),
    () => {},
  );
}
