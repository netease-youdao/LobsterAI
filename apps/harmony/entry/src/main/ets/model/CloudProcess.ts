const phases = ['正在思考','正在分析','正在梳理要点','正在规划下一步','正在推进'];

export function processLabel(label:string,waiting:boolean,age:number,reduced:boolean):string {
  if (!waiting) return label;
  if (age>=30000) return '模型仍在响应，请耐心等待…';
  return phases[reduced ? 0 : Math.floor(Math.max(0,age)/2200)%phases.length];
}

export function elapsedLabel(start:string|undefined,now:number):string {
  const seconds = Math.floor((now-Date.parse(start || ''))/1000);
  if (!(seconds>0)) return '';
  const minutes = Math.floor(seconds/60);
  return minutes>=60 ? Math.floor(minutes/60)+'h '+minutes%60+'m' : minutes ? minutes+'m '+seconds%60+'s' : seconds+'s';
}
