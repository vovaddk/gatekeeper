import type { Api } from "grammy";
import type { ChatPermissions } from "grammy/types";
import { GrammyError } from "grammy";
import type { Logger } from "pino";
import type { Config } from "../config.ts";
import type { Clock } from "../domain/clock.ts";
import type { Rng } from "../domain/random.ts";
import type { AuditRepo, CountersRepo } from "../db/audit.ts";
import type { ChatsRepo } from "../db/chats.ts";
import type { Db } from "../db/database.ts";
import type { JobsRepo } from "../db/jobs.ts";
import type { MembersRepo } from "../db/members.ts";
import type { ModelStore } from "../db/model-store.ts";
import type { SamplesRepo } from "../db/samples.ts";
import type { VerificationsRepo } from "../db/verifications.ts";

export interface Repos {
  readonly chats: ChatsRepo;
  readonly members: MembersRepo;
  readonly verifications: VerificationsRepo;
  readonly jobs: JobsRepo;
  readonly model: ModelStore;
  readonly samples: SamplesRepo;
  readonly audit: AuditRepo;
  readonly counters: CountersRepo;
}

/** Everything a service needs, injected by the composition root (`src/app.ts`). */
export interface CoreDeps {
  readonly config: Config;
  readonly db: Db;
  readonly repos: Repos;
  readonly api: Api;
  readonly clock: Clock;
  readonly rng: Rng;
  readonly logger: Logger;
  readonly me: { readonly id: number; readonly username: string };
}

export const MUTED: ChatPermissions = {
  can_send_messages: false,
  can_send_audios: false,
  can_send_documents: false,
  can_send_photos: false,
  can_send_videos: false,
  can_send_video_notes: false,
  can_send_voice_notes: false,
  can_send_polls: false,
  can_send_other_messages: false,
  can_add_web_page_previews: false,
  can_change_info: false,
  can_invite_users: false,
  can_pin_messages: false,
  can_manage_topics: false,
};

/** "Pass True for all permissions to lift restrictions from a user" (Bot API). */
export const UNRESTRICTED: ChatPermissions = Object.fromEntries(
  Object.keys(MUTED).map((key) => [key, true]),
);

/** Telegram's built-in sender of anonymous-admin messages. */
export const GROUP_ANONYMOUS_BOT_ID = 1087968824;

/**
 * Errors that mean "nothing left to do": the message is already gone, the user already left,
 * the text is unchanged. Retrying them would only burn the rate limit.
 */
export function isSettledError(error: unknown): boolean {
  if (!(error instanceof GrammyError)) return false;
  if (error.error_code !== 400) return false;
  return /message to delete not found|message can't be deleted|message is not modified|message to edit not found|user_not_participant|participant_id_invalid|user not found|member not found|query is too old|query id is invalid/i.test(
    error.description,
  );
}

/** The bot was removed from the chat, or the user blocked it. */
export function isForbiddenError(error: unknown): boolean {
  return error instanceof GrammyError && error.error_code === 403;
}

export function describeError(error: unknown): string {
  if (error instanceof GrammyError)
    return `${error.method}: ${error.error_code} ${error.description}`;
  return error instanceof Error ? error.message : String(error);
}

/** Bot API `until_date` in seconds. */
export function untilDate(nowMs: number, durationMs: number): number {
  return Math.floor((nowMs + durationMs) / 1000);
}
