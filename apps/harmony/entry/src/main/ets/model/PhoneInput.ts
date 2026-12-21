export interface PhoneRegion {
  prefix:string;
  label:string;
  min:number;
  max:number;
  leading?:string;
  trunkZero?:boolean;
}

export const phoneRegions:PhoneRegion[] = [
  {prefix:'86', label:'中国大陆', min:11, max:11, leading:'1'},
  {prefix:'886', label:'中国台湾', min:9, max:9, leading:'9', trunkZero:true},
  {prefix:'852', label:'中国香港', min:8, max:8},
  {prefix:'853', label:'中国澳门', min:8, max:8},
  {prefix:'60', label:'马来西亚', min:9, max:10, leading:'1', trunkZero:true},
  {prefix:'65', label:'新加坡', min:8, max:8}
];

export function phoneRegion(prefix:string):PhoneRegion {
  return phoneRegions.find(region => region.prefix === prefix) || phoneRegions[0];
}

function nationalNumber(region:PhoneRegion, input:string):string {
  return region.trunkZero && input.startsWith('0') ? input.slice(1) : input;
}

// The account provider expects a bare mainland number, or the international calling code and national number separated by a hyphen.
export function loginNumber(input:string, prefix:string = '86'):string {
  const region = phoneRegion(prefix);
  const number = nationalNumber(region,input);
  if (number.length < region.min || number.length > region.max || !/^[1-9][0-9]*$/.test(number)) return '';
  if (region.leading && !number.startsWith(region.leading)) return '';
  return region.prefix === '86' ? number : region.prefix + '-' + number;
}

export function editedNumber(previous:string, input:string, prefix:string):string|undefined {
  const region = phoneRegion(prefix);
  if (region.prefix === '86' && /[ -]/.test(input)) return loginNumber(input.replace(/[ -]/g,'')) || undefined;
  if (/[^0-9]/.test(input)) return undefined;
  // After a switch, allow deletion even if the old number still exceeds the new limit.
  return input.length < previous.length || nationalNumber(region,input).length <= region.max ? input : undefined;
}

export function canRequestCode(phone:string, busy:boolean, prefix:string = '86'):boolean {
  return !busy && !!loginNumber(phone,prefix);
}

export function maskPhoneNumber(value:string, knownPhone:string = ''):string {
  const name = value.trim();
  const digits = knownPhone.replace(/[^0-9]/g,'');
  const numeric = /^[0-9]+$/.test(name);
  if (numeric && name.length >= 8 && name.length <= 10 && (name === digits ||
      phoneRegions.some(region => region.prefix !== '86' && region.prefix + name === digits))) {
    return name.slice(0,2) + '****' + name.slice(-2);
  }
  if (!numeric || name === digits) {
    const international = /^(\+?(?:852|853|65|886|60)[- ]?)([0-9]{2})[0-9]{4,6}([0-9]{2})$/.exec(name);
    if (international) return international[1] + international[2] + '****' + international[3];
  }
  return name.replace(/^(\+?86[- ]?)?([0-9]{3})[0-9]{4}([0-9]{4})$/,'$1$2****$3');
}
