import { z } from 'zod';

/**
 * E3-05 local DEMO. The original pair also runs the scripted city scenarios.
 * Additional simulation residents are created when a player joins.
 * The caller's resident is resolved by the service; no identity, route,
 * timing, or claimed result is accepted in the action request.
 */
export const SHARED_PILOT_RESIDENT_IDS = ['01', '02'] as const;
export type SharedPilotLegacyId = (typeof SHARED_PILOT_RESIDENT_IDS)[number];
export type SharedPilotResidentId = SharedPilotLegacyId | `P${number}`;
export const SHARED_CITY_RESIDENT_IDS: readonly SharedPilotResidentId[] = [
  ...SHARED_PILOT_RESIDENT_IDS,
  ...Array.from({ length: 28 }, (_, i): SharedPilotResidentId => `P${i + 3}`),
];
export function isLegacyResident(id: SharedPilotResidentId): id is SharedPilotLegacyId {
  return id === '01' || id === '02';
}

export const SHARED_PILOT_PLACE_IDS = ['cafe', 'plaza', 'governance', 'works', 'pier', 'forum', 'residence'] as const;
export type SharedPilotPlaceId = (typeof SHARED_PILOT_PLACE_IDS)[number];

/** Label pilot simulation output; use a separate DEMO label as well. */
export const SHARED_PILOT_PROVENANCE = 'AI_SIMULATED' as const;

const uuidV4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export const sharedPilotMoveRequestSchema = z.object({
  requestId: z.string().regex(uuidV4, 'requestId must be a UUID v4').transform((id) => id.toLowerCase()),
  action: z.literal('moveTo'),
  destination: z.object({ place: z.enum(SHARED_PILOT_PLACE_IDS) }).strict(),
}).strict();

export type SharedPilotMoveRequest = z.infer<typeof sharedPilotMoveRequestSchema>;

const actionId = z.string().regex(uuidV4).transform((id) => id.toLowerCase());
export const SHARED_PILOT_LINES = ['greet', 'reply', 'suggest', 'farewell'] as const;
export const SHARED_PILOT_MAX_TURNS = 4;
export const SHARED_PILOT_SPEECH_LIMIT = 120;
export const sharedPilotSurveyIntentSchema = z.enum(['propose', 'accept', 'decline']);
export const sharedPilotSpeechSchema = z.string().trim().min(1).max(SHARED_PILOT_SPEECH_LIMIT);
export const sharedPilotSocialRequestSchema = z.union([
  z.object({ requestId: actionId, action: z.literal('invite'), target: z.enum(SHARED_PILOT_RESIDENT_IDS), venue: z.literal('cafe') }).strict(),
  z.object({ requestId: actionId, action: z.literal('respond'), meetingId: actionId, decision: z.enum(['accept', 'decline']) }).strict(),
  z.object({ requestId: actionId, action: z.literal('say'), meetingId: actionId, line: z.enum(SHARED_PILOT_LINES) }).strict(),
  z.object({ requestId: actionId, action: z.literal('say'), meetingId: actionId, text: sharedPilotSpeechSchema, surveyIntent: sharedPilotSurveyIntentSchema.optional() }).strict(),
]);
export type SharedPilotSocialRequest = z.infer<typeof sharedPilotSocialRequestSchema>;

export const SHARED_PILOT_SURVEY_CHECKS = ['entrance-path', 'pedestrian-passage'] as const;
export const sharedPilotSurveyRequestSchema = z.discriminatedUnion('action', [
  z.object({ requestId: actionId, action: z.literal('proposeSurvey'), meetingId: actionId }).strict(),
  z.object({ requestId: actionId, action: z.literal('respondSurvey'), taskId: actionId, decision: z.enum(['accept', 'decline']) }).strict(),
  z.object({ requestId: actionId, action: z.literal('inspectSurvey'), taskId: actionId, checkId: z.enum(SHARED_PILOT_SURVEY_CHECKS) }).strict(),
  z.object({ requestId: actionId, action: z.literal('submitSurvey'), taskId: actionId }).strict(),
]);
export type SharedPilotSurveyRequest = z.infer<typeof sharedPilotSurveyRequestSchema>;
