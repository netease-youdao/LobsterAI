export const start: (target: string, onEvent: (kind: number, code: number, text: string) => void) => number;
export const send: (handle: number, text: string) => boolean;
export const close: (handle: number) => void;
