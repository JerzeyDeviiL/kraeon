import { useEffect } from 'react';
import { useAuth } from '../api/hooks';
import { scanWorkspace } from '../lib/piiQueue';

// App-level PII scan queue: mounted for every signed-in route, polls for steps
// with pii_status 'pending' in the active workspace and processes them in the
// background so captured images never stay un-blurred.
const POLL_MS = 15_000;

export function PiiScanner() {
  const { workspace } = useAuth();
  useEffect(() => {
    if (!workspace) return;
    let stop = false;
    const run = () => {
      if (!stop) scanWorkspace(workspace.id).catch(() => undefined);
    };
    run();
    const t = setInterval(run, POLL_MS);
    return () => {
      stop = true;
      clearInterval(t);
    };
  }, [workspace?.id]);
  return null;
}
