export function codeDigits(input: string): string {
  return input.replace(/[^0-9]/g, '').slice(0, 6);
}

export function displayPhone(phone: string): string {
  if (phone.includes('-')) return '+' + phone.replace('-', ' ');
  return phone.length === 11 ? phone.slice(0, 3) + ' ' + phone.slice(3, 7) + ' ' + phone.slice(7) : phone;
}

export function resendSeconds(deadline: number, now: number): number {
  return Math.max(0, Math.ceil((deadline - now) / 1000));
}

// Cooldowns are keyed by the same canonical number used for SMS delivery and verification.
export class LoginCodeCooldowns {
  private deadlines:Map<string,number> = new Map();

  record(number:string, now:number):void {
    this.deadlines.set(number,now + 60000);
  }

  remaining(number:string, now:number):number {
    this.deadlines.forEach((deadline,key) => {
      if (deadline <= now) this.deadlines.delete(key);
    });
    return resendSeconds(this.deadlines.get(number) || 0,now);
  }
}
