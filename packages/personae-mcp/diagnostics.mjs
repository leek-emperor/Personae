// Small stable error surface across MCP (text), CLI (JSON) and SDK (Error).
const hints = {
  UNKNOWN_TOOL: 'Run personae --help or request tools/list.',
  INVALID_ARGUMENT: 'Inspect the input with personae schema <tool> or load_skill.',
  NO_BRIDGE:
    'Launch Personae, then run personae doctor. Check PERSONAE_BRIDGE_FILE if using a custom profile.',
  INVALID_BRIDGE: 'Start Personae 0.3+ using the same OS account as the client.',
  UNAUTHORIZED:
    'Refresh your desktop connection. Check that PERSONAE_BRIDGE_FILE points to the running desktop.',
  BRIDGE_UNAVAILABLE: 'Run personae doctor. Check page state before repeating a request.',
  SESSION_BUSY: 'Inspect get_session_status. Use acquire_session with waitMs to queue.',
  SESSION_TIMEOUT: 'Check get_session_status before trying to acquire again.',
  ACTION_IN_PROGRESS: 'Wait for your current operation to finish on this identity.',
  NOT_SESSION_OWNER: 'Use the same client or --session ID that acquired the identity.',
  SESSION_INTERRUPTED: 'Wait for control to return, then observe the page before continuing.',
  SESSION_PAUSED: 'Wait for the person to return control. Poll get_session_status.',
  UNKNOWN_IDENTITY: 'Use list_identities and verify Agent access in the desktop settings.',
  IDENTITY_NOT_OPEN: 'Use open_identity first.',
  STALE_SNAPSHOT: 'Take a fresh snapshot and verify the target before acting.',
  BATCH_STOPPED: 'Check completed actions before continuing. Never replay the whole batch blindly.',
  DIALOG_OPEN: 'Call get_dialog, then handle_dialog after reviewing the message.',
  USER_INPUT_REQUIRED: 'Use request_takeover and wait for the person to finish.',
  RAW_PERMISSION_REQUIRED: 'Prefer structured act steps. Raw access requires desktop approval.',
  FILE_PERMISSION_REQUIRED: 'Enable file access for this identity on the desktop if appropriate.',
  WAIT_TIMEOUT: 'Inspect the page with observe. Check the target and frame.',
  WINDOW_NOT_FOUND: 'Refresh list_tabs for this identity.',
  ELEMENT_NOT_FOUND: 'Take a fresh snapshot. Check the tab and iframe selector.'
}
export function diagnostic(err) {
  const error = err.message || 'Unexpected client failure'
  const code =
    error.match(/^(?:Error: )?([A-Z][A-Z_]+)(?:\b|:)/)?.[1] ||
    (err instanceof SyntaxError || err.code?.startsWith('ERR_PARSE_ARGS')
      ? 'INVALID_ARGUMENT'
      : 'CLIENT_ERROR')
  return { error, code, hint: hints[code] }
}
