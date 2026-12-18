import type { Desktop } from './DesktopCatalog';
import { readable } from './DesktopCatalog.ts';
import { canCreate } from './RemoteContinue.ts';

// Sort only the connection list. A transient disconnect retains the visible
// online state, but never grants permission to start a new task.
export function orderedDevices(devices:Desktop[],presence:Map<string,string>,selected:string = ''):Desktop[] {
  const groups:Desktop[][] = [[],[],[],[],[],[]];
  for (const device of devices) {
    const online = device.connection?.connectionState !== 'removed' && device.remoteEnabled &&
      !device.connectionBlockReason && (presence.get(device.deviceId) ?? device.connectionStatus) === 'online';
    const authorized = readable(device);
    if (authorized && device.deviceId === selected) groups[0].push(device);
    else if (online && authorized) groups[canCreate(device) ? 1 : 2].push(device);
    else if (online) groups[3].push(device);
    else groups[authorized ? 4 : 5].push(device);
  }
  return groups.flat();
}
