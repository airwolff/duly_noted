export { MARKER_TYPES } from './taxonomy.js';
export type { MarkerType } from './taxonomy.js';

export { buildTTokenInput, parseTTokenIndex, validateTTokens } from './t-tokens.js';
export type { Utterance } from './t-tokens.js';

export {
  CALL_ON_CUE,
  CALL_ON_FILLERS,
  CALL_ON_LEAD_INS,
  CALL_ON_REJECT,
  READ_ALOUD_CUE,
  SELF_ID_CUE,
  SPEAKER_EVIDENCE_WINDOW,
  SPEAKER_MAP_SYSTEM_PROMPT,
  formatSpeakerList,
  speakerMapJsonSchema,
  speakerMapOutputSchema,
  verifySpeakerMap,
} from './speaker-map.js';
export type { SpeakerIdentity, SpeakerMap, SpeakerMapOutput } from './speaker-map.js';

export {
  TITLE_MAX_LEN,
  DESCRIPTION_MAX_LEN,
  TITLE_TARGET_MAX_LEN,
  DESCRIPTION_TARGET_MAX_WORDS,
  step1JsonSchema,
  step1OutputSchema,
  step2JsonSchema,
  step2OutputSchema,
  step3JsonSchema,
  step3OutputSchema,
} from './schemas.js';
export type { Step1Marker } from './schemas.js';

export { STEP_1_SYSTEM_PROMPT, STEP_2_SYSTEM_PROMPT, STEP_3_SYSTEM_PROMPT } from './prompts.js';

export { EXECUTIVE_SESSION_PLACEHOLDER, redactExecutiveSessions } from './executive-session.js';
