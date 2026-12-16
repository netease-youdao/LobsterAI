import { interfaceText } from './InterfaceText';
import { maintainActivityShares, protectCacheFile } from './ProfileCache';
import { common } from '@kit.AbilityKit';
import { LengthMetricsUnit } from '@kit.ArkUI';
import { image } from '@kit.ImageKit';
import { fileIo } from '@kit.CoreFileKit';
import { util } from '@kit.ArkTS';
import { ActivityChart, activityColors, compactTokens } from './TokenActivity';

export async function renderActivityCard(ctx:common.UIAbilityContext, chart:ActivityChart, name:string, language:string):Promise<string> {
  const canvas = new OffscreenCanvasRenderingContext2D(2136,1120,new RenderingContextSettings(true),LengthMetricsUnit.PX);
  canvas.scale(2,2);
  const rect = (x:number,y:number,w:number,h:number,r:number,color:string):void => {
    canvas.fillStyle = color;
    if (!r) { canvas.fillRect(x,y,w,h); return; }
    canvas.beginPath(); canvas.moveTo(x+r,y);
    canvas.arcTo(x+w,y,x+w,y+h,r); canvas.arcTo(x+w,y+h,x,y+h,r);
    canvas.arcTo(x,y+h,x,y,r); canvas.arcTo(x,y,x+w,y,r); canvas.closePath(); canvas.fill();
  };
  const label = (value:string,x:number,y:number,width:number,size:number,bold:boolean,muted:boolean,center:boolean):void => {
    canvas.font = (bold ? 'bold ' : '')+size+'px sans-serif';
    canvas.fillStyle = muted ? '#87867F' : '#34312C';
    canvas.textAlign = center ? 'center' : 'left';
    let clipped = value;
    if (canvas.measureText(clipped).width > width) {
      while (clipped && canvas.measureText(clipped+'…').width > width) { clipped = clipped.slice(0,-1); }
      clipped += '…';
    }
    canvas.fillText(clipped,x,y);
  };
  rect(0,0,1068,560,56,'#FFFFFF');
  const weeks = chart.weeks.slice(-26);
  const width = weeks.length*31-6;
  const left = (1068-width)/2;
  const bytes = await ctx.resourceManager.getMediaContent($r('app.media.login_brand').id);
  const source = image.createImageSource(bytes.buffer as ArrayBuffer);
  try {
    const logo = await source.createPixelMap();
    try { canvas.drawImage(logo,left,57,60,60); } finally { await logo.release(); }
  } finally { await source.release(); }
  label(interfaceText('LobsterAI 有道龙虾',language),left+76,90,width-76,36,true,false,false);
  label('@'+name,left+76,120,width-76,24,false,true,false);
  weeks.forEach((week,col) => week.cells.forEach(c => rect(left+col*31,148+c.row*31,25,25,7,activityColors[c.level])));
  const names = ['累计 Token','峰值 Token','当前连续','最长连续'];
  const values = [compactTokens(chart.total,language),compactTokens(chart.peak,language),chart.streak+' '+interfaceText('天',language),chart.longest+' '+interfaceText('天',language)];
  names.forEach((title,i) => {
    const x = left+i*width/4;
    if (i) { rect(x,415,1,62,0,'#ECEAE2'); }
    label(values[i],x+width/8,437,width/4-16,30,true,false,true);
    label(interfaceText(title,language),x+width/8,473,width/4-16,18,false,true,true);
  });
  const directory = ctx.cacheDir+'/usage-shares';
  try { await fileIo.mkdir(directory,true); }
  catch (e) { if (!(await fileIo.stat(directory)).isDirectory()) throw e as Error; }
  await maintainActivityShares(ctx.cacheDir,true);
  const path = directory+'/token-activity-'+util.generateRandomUUID()+'.png';
  protectCacheFile(path);
  const pixels = canvas.getPixelMap(0,0,2136,1120);
  try {
    const file = await fileIo.open(path,fileIo.OpenMode.CREATE | fileIo.OpenMode.WRITE_ONLY);
    try {
      const packer = image.createImagePacker();
      try { await packer.packToFile(pixels,file.fd,{format:'image/png',quality:100}); } finally { await packer.release(); }
    } finally { await fileIo.close(file); }
  } catch (e) { if (await fileIo.access(path)) { await fileIo.unlink(path); } throw e as Error; }
  finally { await pixels.release(); }
  return path;
}
