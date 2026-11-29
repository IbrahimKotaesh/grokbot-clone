// Platform-neutral API contract: server, web and React Native. No Node or DOM imports.

export type AvatarShape =
  | "blob"
  | "pebble"
  | "bean"
  | "egg"
  | "squircle"
  | "tablet"
  | "capsule"
  | "cylinder"
  | "hex"
  | "gem"
  | "crystal"
  | "wedge"
  | "shield"
  | "dome"
  | "arch"
  | "cloud"
  | "teardrop"
  | "leaf"
  | "square"
  | "sparkle"
  | "clover"
  | "flower"
  | "heart"
  | "house"
  | "star"
  | "ghost"
  | "dino"
  | "watermelon"
  | "orange"
  | "olive"
  | "fig"
  | "accountant"
  | "chef"
  | "medic"
  | "architect"
  | "engineer"
  | "florist";

export type AvatarColor =
  | "black"
  | "brown"
  | "red"
  | "orange"
  | "yellow"
  | "green"
  | "cyan"
  | "blue"
  | "violet"
  | "magenta"
  | "gray";

export interface BotChat {
  botId: string;
  generation: number;
  title: string;
  createdAt: number;
  updatedAt: number;
  messageCount: number;
  isMain: boolean;
}

export interface User {
  id: string;
  email: string;
  name: string;
  avatarUrl: string | null;
}

export type PermissionMode = "read_only" | "balanced" | "ask" | "autonomous";

export interface Bot {
  id: string;
  name: string;
  label: string;
  description: string;
  instructions: string;
  sortOrder?: number | null;
  avatarShape: AvatarShape;
  avatarColor: AvatarColor;
  mode: "personal" | "teammate";
  isPrimary: boolean;
  /** 'room' = group chat (members answer instead of the bot itself). */
  kind?: "agent" | "room";
  pinned: boolean;
  /** The sidebar folder this Bot sits in, or null for the main list. */
  folderId?: string | null;
  permissionMode?: PermissionMode;
  agentProvider?: "codex" | "claude" | "claude-code" | "openrouter" | "xai" | "groq";
  model?: string;
  effort: "low" | "medium" | "high" | "xhigh";
  /** Voice chat settings: xAI voice id, speed multiplier (0.7–1.5), BCP-47 language or 'auto'. */
  voice: string;
  voiceSpeed: number;
  voiceLanguage: string;
  /** Sense of humor: low = serious, normal = warm with a light touch, high = playful, with opinions of its own. */
  humor?: "low" | "normal" | "high";
  /** Paused: stopped and quiet (no routines, triggers or messages of its own) until the owner resumes it or writes to it. */
  paused?: boolean;
  generation: number;
  unread: number;
  lastPreview: string | null;
  lastActivityAt: number;
  createdAt: number;
}

/** A transcript row. `seq` orders rows; `updatedSeq` is a per-bot revision counter (rows are rewritten while streaming). */
export interface Row {
  botId: string;
  generation: number;
  seq: number;
  updatedSeq: number;
  kind: RowKind;
  body: RowBody;
  createdAt: number;
}

export type RowKind = "message" | "tool-call" | "card" | "event" | "notice" | "plan";

export type RowBody =
  (MessageBody | ToolCallBody | CardBody | EventBody | NoticeBody | PlanBody) & {
    /** Set on the rows of a reply the person asked to regenerate: kept on record, no longer shown. */
    replaced?: boolean;
  };

/** A live checklist the bot keeps up to date while it works through a multi-step request. */
export interface PlanBody {
  type: "plan";
  title?: string;
  steps: { text: string; status: "pending" | "in_progress" | "done" }[];
}

export interface MessageBody {
  type: "message";
  role: "user" | "assistant";
  text: string;
  streaming?: boolean;
  /** When the bot read this message (the person's own messages only). */
  seenAt?: number;
  /** An emoji the bot put on the person's message. */
  reaction?: string;
  /** Set when a message came from another bot, a routine or a voice call rather than the user typing. */
  from?: { kind: "bot" | "routine" | "voice"; id: string; name: string };
  images?: { id: string; name: string; url: string }[];
  files?: {
    id: string;
    name: string;
    url: string;
    mime: string;
    size: number;
    extractionNote?: string;
  }[];
  citations?: { url: string; title?: string }[];
}

export interface ToolCallBody {
  type: "tool-call";
  callId: string;
  name: string;
  /** Human phrase, e.g. "Clicking on screen". */
  label: string;
  status: "running" | "done" | "error" | "awaiting-approval" | "denied";
  args?: unknown;
  summary?: string;
  /** Data URL thumbnail for computer actions. */
  screenshot?: string;
}

export type CardBody =
  | {
      type: "card";
      card: "approval";
      approvalId: string;
      title: string;
      detail: string;
      /** What will happen, in one plain sentence (written by the bot for commands). */
      summary?: string;
      /** Why it needs the user's OK, in plain words. */
      reason?: string;
      /** The exact command or data, for people who want to check it. */
      technical?: string;
      tool: string;
      toolkit?: string;
      toolkitName?: string;
      logo?: string;
      args: unknown;
      policyKeys?: string[];
      requiresFreshApproval?: boolean;
      /** The owner's plain-words rule that asked for this approval. */
      rule?: string;
      /** An employee-rule final step: approval is needed even on Autonomous. */
      decisive?: boolean;
      status: "pending" | "allowed" | "always" | "denied" | "expired";
    }
  | {
      type: "card";
      card: "question";
      question: string;
      options: string[];
      status: "pending" | "answered" | "dismissed";
      answer?: string;
    }
  | {
      type: "card";
      card: "connect";
      toolkit: string;
      toolkitName: string;
      logo?: string;
      reason: string;
      status: "pending" | "connected" | "skipped";
    }
  | {
      type: "card";
      card: "login";
      /** The website, e.g. "instagram.com". */
      site: string;
      reason: string;
      status: "pending" | "added" | "dismissed";
      /** Kept in the Vault (true) or only for this chat. */
      saved?: boolean;
    }
  | {
      type: "card";
      card: "draft";
      channel: "email" | "slack" | "message";
      to: string;
      subject?: string;
      text: string;
      approvalId: string;
      status: "pending" | "sent" | "discarded";
    };

export interface EventBody {
  type: "event";
  event:
    | "routine-created"
    | "routine-updated"
    | "routine-run"
    | "task-changed"
    | "bot-message"
    | "conversation-cleared"
    | "computer"
    | "voice-call";
  text: string;
  ref?: string;
  /** voice-call only: the call record (set on the end-of-call row). */
  call?: VoiceCallRecord;
}

export interface VoiceCallRecord {
  id: string;
  phase: "started" | "ended";
  durationMs?: number;
  summary?: string;
  transcript?: { role: "user" | "assistant"; text: string }[];
  tasks?: string[];
}

export interface VoiceOption {
  id: string;
  name: string;
  gender?: string;
}

export interface NoticeBody {
  type: "notice";
  text: string;
  tone?: "info" | "warn" | "error";
  /** Badr's included AI ran out: offer a bigger plan, or say when it comes back (ms). */
  action?: "upgrade";
  resetsAt?: number;
}

export type ActivityKind =
  | "thinking"
  | "working"
  | "searching_web"
  | "reading_web"
  | "browsing_web"
  | "on_its_computer"
  | "running_commands"
  | "waiting_on_command"
  | "messaging_named"
  | "connecting_service"
  | "waiting_for_you"
  | "drafting_file"
  | "remembering";

export interface LiveState {
  botId: string;
  generation?: number;
  isRunning: boolean;
  activity: { kind: ActivityKind; detail?: string; since: number } | null;
  awaiting: { reason: string; since: number } | null;
  startedAt: number | null;
}

export interface Routine {
  id: string;
  botId: string;
  name: string;
  prompt: string;
  schedule: string;
  timezone: string;
  enabled: boolean;
  nextRunAt: number | null;
  lastRunAt: number | null;
  description: string;
}

export interface Task {
  id: string;
  botId: string;
  title: string;
  state: "working" | "needs_input" | "done";
  note: string;
  updatedAt: number;
}

export interface Memory {
  id: string;
  botId: string;
  text: string;
  createdAt: number;
  source?: "chat" | "learned";
}

export interface Skill {
  id: string;
  botId: string;
  name: string;
  description: string;
  body: string;
  createdAt: number;
  updatedAt: number;
}

export interface LibraryFile {
  name: string;
  size: number;
  modifiedAt: number;
  isDir: boolean;
}

export interface ComputerState {
  status:
    | "absent"
    | "creating"
    | "starting"
    | "running"
    | "suspending"
    | "suspended"
    | "resuming"
    | "error"
    | "stopped";
  orgoId: string | null;
  error: string | null;
  screens: { botId: string; screenId: string }[];
}

export interface Toolkit {
  slug: string;
  name: string;
  logo?: string;
  description?: string;
  categories: string[];
  managedAuth: boolean;
  noAuth: boolean;
  connected: boolean;
}

/** Server-sent events on GET /api/events */
export type ServerEvent =
  | { type: "notifications" }
  /** Where a bot just pointed on its cloud computer (screen pixels), so viewers can draw its mouse. */
  | { type: "pointer"; botId: string; x: number; y: number; action: "move" | "click" | "scroll" | "drag" }
  | { type: "hello"; serverTime: number }
  | { type: "rows"; botId: string; generation: number; rows: Row[] }
  | { type: "cleared"; botId: string; generation: number }
  | { type: "live"; state: LiveState }
  | { type: "roster" }
  | { type: "bot"; bot: Bot }
  | { type: "computer"; state: ComputerState }
  | { type: "routines"; botId: string }
  | { type: "tasks"; botId: string }
  | { type: "memories"; botId: string }
  | { type: "connections" }
  /** The owner told a waiting Bot to go ahead in the chat: leave Take control. */
  | { type: "control-released" }
  | { type: "ping" };
