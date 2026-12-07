// Types shared by main, renderer, and (later) the capture extension.

export type OrgRole = 'owner' | 'admin' | 'member';
export type WorkspaceRole = 'admin' | 'editor' | 'viewer';
export type GuideStatus = 'draft' | 'published';
export type GuideVisibility = 'private' | 'workspace' | 'public';
export type StepKind = 'step' | 'heading' | 'tip' | 'alert' | 'decision';

export interface User {
  id: string;
  email: string;
  name: string;
  org_role: OrgRole;
  created_at: string;
}

export interface Workspace {
  id: string;
  org_id: string;
  name: string;
  created_at: string;
}

export interface WorkspaceMember {
  workspace_id: string;
  user_id: string;
  role: WorkspaceRole;
  name?: string;
  email?: string;
}

export interface Guide {
  id: string;
  workspace_id: string;
  title: string;
  description: string;
  status: GuideStatus;
  revision: number;
  visibility: GuideVisibility;
  share_token: string | null;
  created_by: string;
  created_at: string;
  updated_at: string;
  // joined fields
  step_count?: number;
  author_name?: string;
}

export interface ClickData {
  x: number;
  y: number;
  w: number;
  h: number;
  vw: number;
  vh: number;
  dpr: number;
  /** target rect origin, same viewport space as x/y (absent = point-only click) */
  rx?: number;
  ry?: number;
  /** how the target rect was found: UIA, page element, or fallback box */
  rectSource?: 'uia' | 'element' | 'fallback';
  /** draw the red target outline (absent = on) */
  highlight?: boolean;
  /** the screenshot already shows the real mouse pointer (no drawn cursor) */
  cursorInImage?: boolean;
}

export interface Step {
  id: string;
  guide_id: string;
  position: number;
  parent_step_id: string | null;
  branch_key: string | null;
  kind: StepKind;
  title: string;
  body_html: string;
  image_id: string | null;
  annotations_json: string | null;
  crop_json: string | null;
  /** PII scan state: pending | clean | blurred (null on pre-migration rows) */
  pii_status?: 'pending' | 'clean' | 'blurred' | null;
  zoom_json: string | null;
  click_json: string | null;
  url: string | null;
  app_name: string | null;
  selector: string | null;
  element_text: string | null;
  revision: number;
  revised_in_guide_rev?: number | null;
  video_id?: string | null;
  video_ms?: number | null;
  created_at: string;
  updated_at: string;
}

export interface Video {
  id: string;
  workspace_id: string | null;
  guide_id: string | null;
  session_id: string | null;
  path: string;
  title: string;
  duration_ms: number | null;
  width: number | null;
  height: number | null;
  size_bytes: number;
  thumbnail_path: string | null;
  trim_start_ms: number;
  trim_end_ms: number | null;
  created_by: string | null;
  created_at: string;
}

export interface StepBranch {
  id: string;
  guide_id: string;
  decision_step_id: string;
  branch_key: string;
  label: string;
  position: number;
  ends_with: 'rejoin' | 'end';
  created_at: string;
}

export interface Image {
  id: string;
  path: string;
  width: number | null;
  height: number | null;
  original_image_id: string | null;
  created_at: string;
}

export interface Me {
  user: User;
  workspaces: Workspace[];
}

export type CaptureEventType = 'click' | 'input' | 'select' | 'key' | 'navigate';

export interface TargetRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface CaptureEvent {
  type: CaptureEventType;
  /** click point in CSS px within the viewport */
  x: number;
  y: number;
  /** viewport size in CSS px */
  vw: number;
  vh: number;
  /** device pixel ratio (click coords * dpr = image px) */
  dpr: number;
  /** bounding rect of the target element, viewport CSS px */
  rect?: TargetRect;
  /** where rect came from (desktop UIA / fallback box); extension omits it */
  rectSource?: 'uia' | 'element' | 'fallback';
  /** desktop live-feed screenshots include the real mouse pointer */
  cursorInImage?: boolean;
  /** accessible label / element text */
  label?: string;
  role?: string;
  tag?: string;
  selector?: string;
  /** typed/selected value — never present for sensitive fields */
  value?: string;
  /** sensitive field (password, cc-*, one-time-code): value omitted */
  sensitive?: boolean;
  url?: string;
  pageTitle?: string;
  /** desktop captures */
  windowTitle?: string;
  appName?: string;
  ts: string;
}

export type CaptureSessionState = 'recording' | 'paused' | 'finished' | 'discarded';

export interface CaptureSession {
  id: string;
  workspace_id: string;
  guide_id: string;
  source: 'browser' | 'desktop';
  state: CaptureSessionState;
  insert_after_step_id: string | null;
  video_id?: string | null;
  video_started_at?: string | null;
  created_by: string;
  created_at: string;
}
