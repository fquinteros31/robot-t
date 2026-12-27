import { scopedKey } from './profile-scope';
export const dismissedIssuesStorage='spot-dismissed-robot-issues-v1';
export const retryLimitStorage='spot-robot-retry-limit-v1';
export function readDismissedIssues(){
  try{const value=JSON.parse(localStorage.getItem(scopedKey(dismissedIssuesStorage))??'[]');return Array.isArray(value)?value.filter((key):key is string=>typeof key==='string'):[];}catch{return [];}
}
export function readRetryLimit(){
  try{const value=JSON.parse(localStorage.getItem(scopedKey(retryLimitStorage))??'null');if(value&&typeof value.enabled==='boolean'&&/^\d{2}:\d{2}:\d{2}$/.test(value.time))return {enabled:value.enabled as boolean,time:value.time as string};}catch{}
  return {enabled:false,time:'10:30:00'};
}
export function saveIssuePreference(key:string,value:unknown){try{localStorage.setItem(scopedKey(key),JSON.stringify(value));}catch{/* Keep the current page usable if storage is unavailable. */}}
