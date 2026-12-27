const secretKey=/secret|signature|cookie|authorization|csrf|token|api.?key|password|credential|session|passkey|recovery|balance|balances|free|locked|body|payload|query|signed|header|chat.?id|(?:^|[_-])uid(?:$|[_-])|user.?id/i;
export function redactLogText(value:string){
  return value
    .replace(/\b(https?:\/\/[^\s?#"'<>]+)\?[^\s"'<>]*/gi,'$1?[REDACTED]')
    .replace(/\b(\/[A-Za-z0-9._~%/-]+)\?[^\s"'<>)]*/g,'$1?[REDACTED]')
    .replace(/\/bot[^/\s"'<>]+\//gi,'/bot[REDACTED]/')
    .replace(/((?:api[_-]?key|api[_-]?secret|signature|authorization|cookie|set-cookie|csrf|token|password|chat[_-]?id|uid)\s*["']?\s*[:=]\s*["']?)[^\s&,;"'}]+/gi,'$1[REDACTED]')
    .replace(/Bearer\s+\S+/gi,'Bearer [REDACTED]').replace(/\b[A-Za-z0-9+/=_-]{64,}\b/g,'[REDACTED]').slice(0,8000);
}
export function safeLogValue(value:unknown,depth=0,seen=new WeakSet<object>()):unknown {
  if(depth>6)return '[depth limit]';
  if(typeof value==='string')return redactLogText(value);
  if(value===null||typeof value==='number'||typeof value==='boolean')return value;
  if(value===undefined)return undefined;
  if(typeof value!=='object')return String(value);
  if(seen.has(value))return '[circular]';seen.add(value);
  if(value instanceof Error){
    const detail=value as Error&{code?:unknown;ambiguous?:boolean;cause?:unknown;errors?:unknown};
    return {
      name:detail.name,message:redactLogText(detail.message),stack:detail.stack?redactLogText(detail.stack):undefined,
      code:safeLogValue(detail.code,depth+1,seen),ambiguous:detail.ambiguous,
      cause:detail.cause?safeLogValue(detail.cause,depth+1,seen):undefined,
      errors:Array.isArray(detail.errors)?safeLogValue(detail.errors,depth+1,seen):undefined,
    };
  }
  if(Array.isArray(value))return value.slice(0,100).map(item=>safeLogValue(item,depth+1,seen));
  return Object.fromEntries(Object.entries(value).slice(0,80).map(([key,item])=>[key,secretKey.test(key)?'[REDACTED]':safeLogValue(item,depth+1,seen)]));
}
