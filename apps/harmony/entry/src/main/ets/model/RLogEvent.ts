// Business telemetry accepts only stable action names and protocol fields.
// Runtime context is separate so a caller cannot override identity or attribution.
export interface RLogEvent {
  action:string;
  fields:Record<string,string>;
  context:Record<string,string>;
  revision:number;
  id:string;
  createdAt:number;
}

export interface RLogInstallation {
  uuid:string;
  firstChannel:string;
}

const command:string[] = ['command_id','command_type','command_status','conversation_state','input_mode','attachment_count','decision'];
const specific:Record<string,string[]> = {
  app_started:[], lifecycle:[], auth_action:[],
  input_submit:command, remote_command:command,
  device_action:['device_platform','device_app_version','connection_status','grant_status'],
  model_selected:['model_source','selection_mode'], agent_selected:['agent_kind'],
  voice_input:['recording_duration_ms','has_transcript'],
  purchase_action:['product_id','plan_id','store_environment','fulfillment_status'],
  ad_action:['placement','ad_id','ad_revision','creative_type'],
  feedback_action:['category','image_count','include_logs'],
  setting_changed:['setting_key','old_value','new_value'],
  navigation:['section'], recommendation:['recommendation_id','example_id'],
  file_action:['resource_source','file_category','file_bytes','total_bytes','attachment_count','version_mode'],
  history_action:['result_count'], usage_action:['activity_mode','category'], search_action:['result_count'],
  agent_settings_action:['section'], conversation_action:['decision'], check_in_action:[],
  storage_action:['category'], drawer_action:[], help_action:['category'], pricing_action:['category']
};
const actions = new Set<string>(Object.keys(specific));
const common = ['operation','operation_id','stage','outcome','reason_code','duration_ms','page','entry'];
const numbers = ['duration_ms','recording_duration_ms','attachment_count','total_bytes','image_count','file_bytes','result_count'];
const contextKeys = ['is_logged_in','log_Usid','user_identity_state','user_id','identityType','is_subscriber','subscriptionStatus',
  'app_version','app_build','os_version','os_arch','language','environment','is_simulator'];
const maxUrlBytes = 8192;

export function validRLogUuid(value:string):boolean {
  return typeof value === 'string' && /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(value);
}

export function validRLogChannel(value:string):boolean {
  return typeof value === 'string' && /^[a-z][a-z0-9_-]{0,63}$/.test(value);
}

function validValue(key:string,value:string):boolean {
  if (typeof value !== 'string' || value.length > maxUrlBytes) return false;
  if (key === 'command_id' || key === 'operation_id') return validRLogUuid(value);
  if (key === 'has_transcript' || key === 'include_logs') return value === 'true' || value === 'false';
  if (numbers.includes(key)) {
    // Match Android's signed Long bound without losing precision in a JS number.
    if (!/^(?:\+?[0-9]+|-0+)$/.test(value)) return false;
    const digits = value.replace(/^[+-]?0*/,'');
    return digits.length < 19 || (digits.length === 19 && digits <= '9223372036854775807');
  }
  return /^[A-Za-z0-9_.-]{1,96}$/.test(value);
}

export function validRLogEvent(event:RLogEvent):boolean {
  if (!actions.has(event.action) || !validRLogUuid(event.id) ||
      !Number.isSafeInteger(event.createdAt) || event.createdAt < 0 || !event.fields || !event.context) return false;
  const keys = Object.keys(event.fields);
  if (keys.length > 32 || !keys.every(key => (common.includes(key) || specific[event.action].includes(key)) &&
    validValue(key,event.fields[key]))) return false;
  return Object.keys(event.context).every(key => contextKeys.includes(key) &&
    typeof event.context[key] === 'string' && event.context[key].length <= maxUrlBytes);
}

// java.net.URLEncoder keeps '*' and encodes spaces as '+'.
function formEncode(value:string):string {
  return encodeURIComponent(value).replace(/%20/g,'+').replace(/[!'()~]/g,
    (ch:string):string => '%'+ch.charCodeAt(0).toString(16).toUpperCase());
}

export function rlogUrl(event:RLogEvent,installation:RLogInstallation,channel:string):string|undefined {
  if (!validRLogEvent(event) || !validRLogUuid(installation.uuid) || !validRLogChannel(installation.firstChannel) ||
    !validRLogChannel(channel)) return undefined;
  const values:Record<string,string> = {
    _npid:'wisdom', _ncat:'actions', action:'lobsterai_harmony_'+event.action, uuid:installation.uuid,
    eventId:event.id, uts:String(event.createdAt), os_platform:'harmony', client_schema_version:'3',
    firstKeyfrom:installation.firstChannel, latestKeyfrom:channel, keyfrom:channel, distribution_channel:channel
  };
  Object.assign(values,event.context,event.fields);
  try {
    const query = Object.keys(values).sort().map(key => formEncode(key)+'='+formEncode(values[key])).join('&');
    const url = 'https://rlogs.youdao.com/rlog.php?'+query;
    // All bytes in an encoded query are ASCII.
    return url.length <= maxUrlBytes ? url : undefined;
  } catch {
    return undefined; // Malformed UTF-16 must not interfere with the business operation.
  }
}
