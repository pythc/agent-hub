import { z } from 'zod'
import { browserToolSchema } from './browser-contract.ts'
import { desktopToolDefinition } from './cua-desktop.ts'
import { spec } from './direct-assistant-tools.ts'

export const directBrowserInput = browserToolSchema
  .omit({profileId:true,credentialId:true,reason:true,download:true,durationMs:true,inlineImage:true})
  .extend({action:z.enum([
    'open','snapshot','screenshot','navigate','click','fill','press','scroll',
    'back','forward','reload','new_tab','select_tab','close_tab','close',
  ])})

export const directBrowserTool = spec('browser_control',
  'Use the authorized Ego Lite profile in a Space reserved for this task. Open returns the session id. Snapshot returns tabs, element refs and revision. Screenshot returns a PNG resource.', directBrowserInput)

export const directDesktopInput = desktopToolDefinition.validator.extend({action:z.enum([
  'schema','check_permissions','list_apps','list_windows','get_window_state','get_desktop_state',
  'verify_state','zoom','launch_app','click','double_click','right_click','scroll','drag','type_text',
  'press_key','hotkey','set_value',
])})

export const directDesktopTool = spec('desktop_control',
  'Operate desktop applications through Cua Driver. Locate the app and window, then inspect its elements with get_window_state. Use schema with arguments.tool for exact parameters. Capture the target window for coordinate clicks. Verify the result from fresh state.', directDesktopInput)
