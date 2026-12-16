import {readFileSync} from 'node:fs';
import {stripTypeScriptTypes} from 'node:module';
import {runInNewContext} from 'node:vm';
import {createSnapshots,writeSnapshot,readSnapshot} from '../../entry/src/main/ets/model/SnapshotSql.ts';
import * as unread from '../../entry/src/main/ets/model/SessionUnread.ts';

export function openCache(sqlite){
  const store={
    beginTransaction:()=>sqlite.exec('BEGIN'),commit:()=>sqlite.exec('COMMIT'),rollBack:()=>sqlite.exec('ROLLBACK'),
    executeSync:(sql,args=[])=>sqlite.prepare(sql).run(...args),
    querySqlSync(sql,args) {
      const stmt=sqlite.prepare(sql);
      stmt.setReturnArrays(true);
      const rows=stmt.all(...args);
      let index=-1;
      return {goToFirstRow:()=>{index=0;return rows.length>0;},goToNextRow:()=>++index<rows.length,
        getString:i=>rows[index][i],getDouble:i=>rows[index][i],close(){}};
    }
  };
  const ets=readFileSync(new URL('../../entry/src/main/ets/model/ConversationCache.ets',import.meta.url),'utf8')
    .replace(/^import .*?;$/gm,'').replace(/^export /gm,'');
  const Cache=runInNewContext(stripTypeScriptTypes(ets)+'\nConversationCache',{...unread,createSnapshots,writeSnapshot,readSnapshot,
    relationalStore:{getRdbStoreSync:()=>store,SecurityLevel:{S3:3}}});
  return {cache:new Cache({}),store};
}
