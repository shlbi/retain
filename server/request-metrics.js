// Each warm instance batches technical measurements by Eastern reporting date.
const easternDate = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit'
});

export function createRequestMetrics() {
  const pending = new Map();
  return function record(db, status, elapsed) {
    const day = easternDate.format(Date.now());
    let batch = pending.get(day);
    if (!batch) {
      batch = {requests: 0, errors: 0, ms: 0};
      batch.done = new Promise(resolve => setTimeout(resolve, 200)).then(async () => {
        pending.delete(day);
        try {
          await db.rpc('workspace_record_batch', {
            p_day: day, p_requests: batch.requests, p_errors: batch.errors, p_total_ms: batch.ms
          }, 2000);
        } catch { /* Technical monitoring is best effort. */ }
      });
      pending.set(day, batch);
    }
    batch.requests++;
    if (status >= 500) batch.errors++;
    batch.ms += elapsed;
    return batch.done;
  };
}
