export interface ActivityDay { date:string; totalTokens:number }
export interface ActivityCell { date:string; row:number; value:number; level:number; description:string }
export interface ActivityWeek { month:string; cells:ActivityCell[] }
export interface ActivityChart { weeks:ActivityWeek[]; total:number; peak:number; streak:number; longest:number }
export const activityColors = ['#EBEDF0','#C6DBEF','#6BAED6','#2171B5','#08519C'];
export const activityModes = ['每日','每周','累计'];
const dayMillis = 86400000;

export function compactTokens(n:number, language:string = 'zh-Hans'):string {
  if (language === 'en') {
    if (n >= 1e9) return (n/1e9).toFixed(1)+'B';
    if (n >= 1e6) return (n/1e6).toFixed(1)+'M';
    if (n >= 1e3) return (n/1e3).toFixed(1)+'K';
    return String(n);
  }
  if (n >= 100000000) { return (n/100000000).toFixed(1)+'亿'; }
  return n >= 10000 ? (n/10000).toFixed(1)+'万' : n.toLocaleString('en-US');
}

export function activityChart(days:ActivityDay[], now:number, mode:string, language:string = 'zh-Hans'):ActivityChart {
  const chart:ActivityChart = {weeks:[],total:0,peak:0,streak:0,longest:0};
  const values = new Map<string,number>();
  for (const d of days) {
    if (!Number.isSafeInteger(d.totalTokens) || typeof d.date !== 'string') { throw new Error('Invalid token activity'); }
    values.set(d.date,Math.max(0,d.totalTokens));
  }
  const end = Math.floor((now + 8*3600000)/dayMillis)*dayMillis;
  let maximum = 0;
  for (let stamp=end-364*dayMillis; stamp<=end; stamp+=dayMillis) {
    const date = new Date(stamp);
    const row = (date.getUTCDay()+6)%7;
    if (!chart.weeks.length || row === 0) { chart.weeks.push({month:'',cells:[]}); }
    const week = chart.weeks[chart.weeks.length-1];
    const iso = date.toISOString().slice(0,10);
    if (iso.endsWith('-01')) { week.month = iso.slice(0,7); }
    const tokens = values.get(iso) ?? 0;
    chart.total += tokens;
    chart.peak = Math.max(chart.peak,tokens);
    chart.streak = tokens ? chart.streak+1 : 0;
    chart.longest = Math.max(chart.longest,chart.streak);
    const value = mode === '累计' ? chart.total : tokens;
    week.cells.push({date:iso,row,value,level:0,description:''});
    maximum = Math.max(maximum,value);
  }
  if (chart.weeks.findIndex(w => !!w.month) >= 3) { chart.weeks[0].month = chart.weeks[0].cells[0].date.slice(0,7); }
  if (mode === '每周') {
    maximum = Math.max(...chart.weeks.map(w => w.cells.reduce((sum,c) => sum+c.value,0)));
  }
  chart.weeks.forEach(w => {
    const sum = w.cells.reduce((total,c) => total+c.value,0);
    w.cells.forEach(c => {
      const color = mode === '每周' && c.value ? sum : c.value;
      c.level = maximum > 0 ? Math.ceil(color/maximum*4) : 0;
      const amount = compactTokens(c.value,language);
      if (mode === '每周') {
        c.value = sum;
        const monday = new Date(Date.parse(c.date)-c.row*dayMillis);
        const weeklyAmount = compactTokens(sum,language);
        c.description = language === 'en'
          ? monday.toISOString().slice(0,10)+' used '+weeklyAmount+' tokens that week'
          : monday.getUTCFullYear()+'年'+(monday.getUTCMonth()+1)+'月'+monday.getUTCDate()+'日 当周使用了 '+weeklyAmount+' 个 Token';
      } else {
        c.description = language === 'en' ? c.date+' used '+amount+' tokens' : c.date+' 使用了 '+amount+' 个 Token';
      }
    });
  });
  return chart;
}

export interface MetricLayout { size:number; stacked:boolean }

export function metricLayout(available:number,unitWidth:number,widthAt:(size:number)=>number):MetricLayout {
  let standalone = 0;
  for (let size=26; size>=17; size--) {
    const width = widthAt(size);
    if (width+unitWidth <= available) return {size:size,stacked:false};
    if (!standalone && width <= available) standalone = size;
  }
  return {size:standalone || 18,stacked:true};
}
