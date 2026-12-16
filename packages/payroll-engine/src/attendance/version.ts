/**
 * Version of the attendance engine's rules. Bump it with any change that can alter a computed
 * day: the API folds it into each record's input hash, so "Process range" re-applies the fix to
 * every unlocked record instead of skipping it as unchanged.
 */
export const ATTENDANCE_ENGINE_VERSION = 1;
