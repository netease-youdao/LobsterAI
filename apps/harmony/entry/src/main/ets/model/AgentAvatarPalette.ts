export interface AvatarColors {
  surfaceTop:string;
  surfaceBottom:string;
  glow:string;
  glowEnd:string;
  borderTop:string;
  borderBottom:string;
  glyphTop:string;
  glyphBottom:string;
}

function colors(surfaceTop:string,surfaceBottom:string,glow:string,borderTop:string,borderBottom:string,
  glyphTop:string,glyphBottom:string):AvatarColors {
  return {surfaceTop,surfaceBottom,glow,glowEnd:'#00'+glow.slice(3),borderTop,borderBottom,glyphTop,glyphBottom};
}

function channel(color:string,offset:number):number { return parseInt(color.slice(offset,offset+2),16); }
function hex(value:number):string { return Math.round(value).toString(16).padStart(2,'0'); }
function mix(first:string,second:string,ratio:number):string {
  return '#'+[1,3,5].map(offset=>hex(channel(first,offset)*(1-ratio)+channel(second,offset)*ratio)).join('');
}
function tint(color:string,opacity:number):string { return '#'+hex(opacity*255)+color.slice(1); }

// Retain the palette hue while applying Android's saturation and brightness adjustments.
function shade(color:string,saturation:number,brightness:number,limit:number):string {
  const rgb = [1,3,5].map(offset=>channel(color,offset)/255);
  const high = Math.max(...rgb);
  const low = Math.min(...rgb);
  const value = Math.min(limit,high*brightness);
  return '#'+rgb.map(c=>hex(255*value*(1-saturation+saturation*(high===low ? 1 : (c-low)/(high-low))))).join('');
}

export function avatarColors(light:string,dark:string,main:boolean,emoji:boolean,night:boolean):AvatarColors {
  if (emoji) {
    return night ? colors('#2E3240','#1E212C','#00000000','#29FFFFFF','#0AFFFFFF','#FFFFFF','#FFFFFF') :
      colors('#FFFFFF','#EDEFF5','#00000000','#180F172A','#14000000','#000000','#000000');
  }
  if (main) {
    return night ? colors('#3B211B','#241411','#38FF704D','#4DFF967D','#0FFFFFFF','#FF8E72','#F24C2B') :
      colors('#FFF6F3','#FFE1D6','#26FF5A36','#21DF3417','#2EDF3417','#FF6442','#DF3417');
  }
  if (night) {
    return colors(mix('#1D202C',dark,.36),mix('#13151E',dark,.24),tint(light,.18),tint(light,.30),
      '#0FFFFFFF',mix(light,'#FFFFFF',.22),shade(dark,.68,1.65,.94));
  }
  const top = shade(dark,.78,1.48,.86);
  const bottom = shade(dark,.86,1.12,.64);
  return colors(mix('#FFFFFF',light,.18),mix('#FFFFFF',light,.52),tint(top,.14),tint(bottom,.13),tint(bottom,.16),top,bottom);
}
