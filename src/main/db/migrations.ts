// Ordered SQL migrations applied via PRAGMA user_version.
// New migrations are appended; never edit an applied one.

export const migrations: string[] = [
  // v1: full schema (all tables, including those used by later phases)
  `
  CREATE TABLE org (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    created_at TEXT NOT NULL
  );

  CREATE TABLE users (
    id TEXT PRIMARY KEY,
    email TEXT NOT NULL UNIQUE,
    name TEXT NOT NULL,
    password_hash TEXT NOT NULL,
    org_role TEXT NOT NULL DEFAULT 'member' CHECK (org_role IN ('owner','admin','member')),
    created_at TEXT NOT NULL
  );

  CREATE TABLE sessions (
    token TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at TEXT NOT NULL,
    expires_at TEXT NOT NULL
  );

  CREATE TABLE workspaces (
    id TEXT PRIMARY KEY,
    org_id TEXT NOT NULL REFERENCES org(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    created_at TEXT NOT NULL
  );

  CREATE TABLE workspace_members (
    workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    role TEXT NOT NULL CHECK (role IN ('admin','editor','viewer')),
    PRIMARY KEY (workspace_id, user_id)
  );

  CREATE TABLE guides (
    id TEXT PRIMARY KEY,
    workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    title TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','published')),
    revision INTEGER NOT NULL DEFAULT 1,
    visibility TEXT NOT NULL DEFAULT 'workspace' CHECK (visibility IN ('private','workspace','public')),
    share_token TEXT,
    created_by TEXT NOT NULL REFERENCES users(id),
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE INDEX idx_guides_workspace ON guides(workspace_id);

  CREATE TABLE images (
    id TEXT PRIMARY KEY,
    path TEXT NOT NULL,
    width INTEGER,
    height INTEGER,
    original_image_id TEXT REFERENCES images(id),
    created_at TEXT NOT NULL
  );

  CREATE TABLE steps (
    id TEXT PRIMARY KEY,
    guide_id TEXT NOT NULL REFERENCES guides(id) ON DELETE CASCADE,
    position INTEGER NOT NULL,
    parent_step_id TEXT REFERENCES steps(id) ON DELETE CASCADE,
    branch_key TEXT,
    kind TEXT NOT NULL DEFAULT 'step' CHECK (kind IN ('step','heading','tip','alert','decision')),
    title TEXT NOT NULL DEFAULT '',
    body_html TEXT NOT NULL DEFAULT '',
    image_id TEXT REFERENCES images(id),
    annotations_json TEXT,
    zoom_json TEXT,
    click_json TEXT,
    url TEXT,
    app_name TEXT,
    selector TEXT,
    element_text TEXT,
    revision INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE INDEX idx_steps_guide ON steps(guide_id, position);

  CREATE TABLE videos (
    id TEXT PRIMARY KEY,
    guide_id TEXT REFERENCES guides(id) ON DELETE SET NULL,
    path TEXT NOT NULL,
    duration_ms INTEGER,
    width INTEGER,
    height INTEGER,
    created_at TEXT NOT NULL
  );

  CREATE TABLE view_events (
    id TEXT PRIMARY KEY,
    guide_id TEXT NOT NULL REFERENCES guides(id) ON DELETE CASCADE,
    viewer_key TEXT,
    created_at TEXT NOT NULL
  );

  CREATE TABLE api_tokens (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    token_hash TEXT NOT NULL UNIQUE,
    scopes TEXT NOT NULL DEFAULT 'read',
    created_at TEXT NOT NULL,
    last_used_at TEXT,
    revoked_at TEXT
  );

  CREATE TABLE webhooks (
    id TEXT PRIMARY KEY,
    workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    url TEXT NOT NULL,
    secret TEXT,
    events_json TEXT NOT NULL DEFAULT '[]',
    created_at TEXT NOT NULL
  );

  CREATE TABLE invites (
    id TEXT PRIMARY KEY,
    workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    email TEXT NOT NULL,
    role TEXT NOT NULL CHECK (role IN ('admin','editor','viewer')),
    token TEXT NOT NULL UNIQUE,
    created_by TEXT NOT NULL REFERENCES users(id),
    created_at TEXT NOT NULL,
    accepted_at TEXT
  );

  CREATE TABLE pins (
    id TEXT PRIMARY KEY,
    guide_id TEXT NOT NULL REFERENCES guides(id) ON DELETE CASCADE,
    step_id TEXT REFERENCES steps(id) ON DELETE SET NULL,
    user_id TEXT NOT NULL REFERENCES users(id),
    page_url TEXT,
    x REAL,
    y REAL,
    created_at TEXT NOT NULL
  );

  CREATE TABLE audit_log (
    id TEXT PRIMARY KEY,
    actor_id TEXT,
    action TEXT NOT NULL,
    entity TEXT,
    entity_id TEXT,
    data_json TEXT,
    created_at TEXT NOT NULL
  );

  CREATE TABLE settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );
  `,
  // v2: at most one step.revision bump per guide revision (publish increments
  // guide.revision); steps created during a draft start with
  // revised_in_guide_rev = that draft's revision so edits don't mark them.
  `
  ALTER TABLE steps ADD COLUMN revised_in_guide_rev INTEGER;
  UPDATE steps SET revised_in_guide_rev =
    (SELECT revision FROM guides WHERE guides.id = steps.guide_id);
  `,
  // v3: capture sessions (browser extension + desktop), pairing codes, and
  // step attribution so restart/discard can remove a session's steps.
  `
  CREATE TABLE capture_sessions (
    id TEXT PRIMARY KEY,
    workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    guide_id TEXT NOT NULL REFERENCES guides(id) ON DELETE CASCADE,
    source TEXT NOT NULL CHECK (source IN ('browser','desktop')),
    state TEXT NOT NULL DEFAULT 'recording'
      CHECK (state IN ('recording','paused','finished','discarded')),
    insert_after_step_id TEXT REFERENCES steps(id) ON DELETE SET NULL,
    last_inserted_step_id TEXT REFERENCES steps(id) ON DELETE SET NULL,
    created_guide INTEGER NOT NULL DEFAULT 0,
    created_by TEXT NOT NULL REFERENCES users(id),
    created_at TEXT NOT NULL
  );
  CREATE INDEX idx_capture_sessions_ws ON capture_sessions(workspace_id, created_at);

  ALTER TABLE steps ADD COLUMN capture_session_id TEXT
    REFERENCES capture_sessions(id) ON DELETE SET NULL;

  CREATE TABLE pairing_codes (
    code TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    expires_at TEXT NOT NULL
  );
  `,
  // v4: branching (decision steps own labelled branches of steps) and a manual
  // crop rect on steps (composes with / overrides auto-zoom).
  `
  CREATE TABLE step_branches (
    id TEXT PRIMARY KEY,
    guide_id TEXT NOT NULL REFERENCES guides(id) ON DELETE CASCADE,
    decision_step_id TEXT NOT NULL REFERENCES steps(id) ON DELETE CASCADE,
    branch_key TEXT NOT NULL,
    label TEXT NOT NULL DEFAULT '',
    position INTEGER NOT NULL DEFAULT 0,
    ends_with TEXT NOT NULL DEFAULT 'rejoin' CHECK (ends_with IN ('rejoin','end')),
    created_at TEXT NOT NULL,
    UNIQUE(decision_step_id, branch_key)
  );
  CREATE INDEX idx_step_branches_decision ON step_branches(decision_step_id, position);

  ALTER TABLE steps ADD COLUMN crop_json TEXT;
  `,
  // v5: PII scan status per step — 'pending' (image attached, not yet scanned),
  // 'clean' (scanned, nothing found / no image), 'blurred' (privacy regions
  // applied). Lets exports/share paths refuse or await unscanned steps.
  `
  ALTER TABLE steps ADD COLUMN pii_status TEXT;
  UPDATE steps SET pii_status = CASE
    WHEN image_id IS NULL OR annotations_json IS NOT NULL THEN 'clean'
    ELSE 'pending' END;
  `,
  // v6: video recording — extend videos with library metadata and link
  // capture sessions / steps to a recording with per-step timestamps.
  `
  ALTER TABLE videos ADD COLUMN workspace_id TEXT REFERENCES workspaces(id) ON DELETE CASCADE;
  ALTER TABLE videos ADD COLUMN session_id TEXT REFERENCES capture_sessions(id) ON DELETE SET NULL;
  ALTER TABLE videos ADD COLUMN title TEXT NOT NULL DEFAULT '';
  ALTER TABLE videos ADD COLUMN size_bytes INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE videos ADD COLUMN thumbnail_path TEXT;
  ALTER TABLE videos ADD COLUMN trim_start_ms INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE videos ADD COLUMN trim_end_ms INTEGER;
  ALTER TABLE videos ADD COLUMN created_by TEXT;
  ALTER TABLE capture_sessions ADD COLUMN video_id TEXT REFERENCES videos(id) ON DELETE SET NULL;
  ALTER TABLE capture_sessions ADD COLUMN video_started_at TEXT;
  ALTER TABLE steps ADD COLUMN video_id TEXT REFERENCES videos(id) ON DELETE SET NULL;
  ALTER TABLE steps ADD COLUMN video_ms INTEGER;
  `,
  // v7: phase 5 — share/embed analytics detail, webhook delivery queue,
  // per-guide access overrides, invite expiry, api token workspace scope,
  // user deactivation, workspace archiving, integration targets.
  `
  ALTER TABLE view_events ADD COLUMN duration_ms INTEGER;
  ALTER TABLE view_events ADD COLUMN max_step INTEGER;
  ALTER TABLE view_events ADD COLUMN source TEXT;
  ALTER TABLE invites ADD COLUMN expires_at TEXT;
  ALTER TABLE api_tokens ADD COLUMN workspace_id TEXT;
  ALTER TABLE users ADD COLUMN deactivated_at TEXT;
  ALTER TABLE workspaces ADD COLUMN archived_at TEXT;
  CREATE TABLE webhook_deliveries (
    id TEXT PRIMARY KEY,
    webhook_id TEXT NOT NULL REFERENCES webhooks(id) ON DELETE CASCADE,
    event TEXT NOT NULL,
    payload_json TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending',
    attempts INTEGER NOT NULL DEFAULT 0,
    next_attempt_at TEXT,
    response_code INTEGER,
    error TEXT,
    created_at TEXT NOT NULL
  );
  CREATE INDEX idx_wh_deliveries_due ON webhook_deliveries(status, next_attempt_at);
  CREATE TABLE guide_access (
    guide_id TEXT NOT NULL REFERENCES guides(id) ON DELETE CASCADE,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    role TEXT NOT NULL CHECK (role IN ('view','edit')),
    PRIMARY KEY (guide_id, user_id)
  );
  CREATE TABLE integration_targets (
    guide_id TEXT NOT NULL,
    provider TEXT NOT NULL,
    external_id TEXT,
    external_url TEXT,
    parent_id TEXT,
    updated_at TEXT,
    PRIMARY KEY (guide_id, provider)
  );
  `,
];
